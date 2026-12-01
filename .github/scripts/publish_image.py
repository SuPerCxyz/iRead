"""Publish a Docker image already checked in the same GitHub Actions job."""

import base64
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


GHCR = "https://ghcr.io"
BEIJING = timezone(timedelta(hours=8))
STABLE = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
IMAGE_MANIFEST_TYPES = (
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
)
MANIFEST_TYPES = (
    *IMAGE_MANIFEST_TYPES,
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(url, headers=None, method="GET", body=None):
    """Read a small registry object without forwarding credentials on redirect."""
    with build_opener(NoRedirect()).open(Request(url, data=body, headers=headers or {}, method=method), timeout=20) as response:
        payload = response.read(4 * 1024 * 1024 + 1)
        if len(payload) > 4 * 1024 * 1024:
            raise RuntimeError("Registry metadata exceeds the expected size.")
        return payload, response.headers


def sha256(body):
    return "sha256:" + hashlib.sha256(body).hexdigest()


@dataclass(frozen=True)
class Manifest:
    body: bytes
    media_type: str
    digest: str


class Registry:
    def __init__(self, name, actor, password):
        self.name = name
        self.root = f"{GHCR}/v2/{name}"
        credentials = base64.b64encode(f"{actor}:{password}".encode()).decode()
        query = urlencode({"service": "ghcr.io", "scope": f"repository:{name}:pull,push"})
        body, _ = request(f"{GHCR}/token?{query}", {"Authorization": f"Basic {credentials}"})
        self.headers = {"Authorization": f"Bearer {json.loads(body)['token']}"}

    def manifest(self, tag):
        try:
            body, headers = request(f"{self.root}/manifests/{quote(tag, safe='')}", {
                **self.headers, "Accept": ", ".join(MANIFEST_TYPES),
            })
        except HTTPError as error:
            error.close()
            if error.code == 404:
                return None
            raise
        digest = sha256(body)
        media_type = headers.get_content_type()
        if headers.get("Docker-Content-Digest") != digest or media_type not in MANIFEST_TYPES:
            raise RuntimeError("Unexpected manifest digest or media type.")
        return Manifest(body, media_type, digest)

    def labels(self, manifest):
        if manifest.media_type not in IMAGE_MANIFEST_TYPES:
            raise RuntimeError("The fixed tag is an image index. Its revision cannot be verified, so it is retained.")
        digest = json.loads(manifest.body)["config"]["digest"]
        if not DIGEST.fullmatch(digest):
            raise RuntimeError("Invalid image config digest.")
        try:
            body, _ = request(f"{self.root}/blobs/{digest}", self.headers)
        except HTTPError as error:
            redirect = urlsplit(error.headers.get("Location", ""))
            error.close()
            if error.code not in (302, 307, 308) or redirect.scheme != "https" or not redirect.hostname or redirect.username:
                raise
            body, _ = request(redirect.geturl())
        if sha256(body) != digest:
            raise RuntimeError("Registry image config digest differs from manifest.")
        return json.loads(body)["config"].get("Labels") or {}

    def tags(self):
        url = self.root + "/tags/list?n=100"
        visited = set()
        while url:
            if url in visited:
                raise RuntimeError("Registry tag pagination loop.")
            visited.add(url)
            body, headers = request(url, self.headers)
            yield from json.loads(body).get("tags") or ()
            link = headers.get("Link")
            if not link:
                return
            match = re.fullmatch(r'\s*<([^>]+)>;\s*rel="?next"?\s*', link)
            if not match:
                raise RuntimeError("Unexpected registry pagination link.")
            url = urljoin(url, match[1])
            link_parts = urlsplit(url)
            if (link_parts.scheme, link_parts.netloc, link_parts.path) != ("https", "ghcr.io", f"/v2/{self.name}/tags/list"):
                raise RuntimeError("Registry pagination changed its endpoint.")

    def alias(self, tag, manifest):
        request(f"{self.root}/manifests/{tag}", {
            **self.headers, "Content-Type": manifest.media_type,
        }, "PUT", manifest.body)
        if required_manifest(self, tag).digest != manifest.digest:
            raise RuntimeError(f"Alias {tag} differs from the verified digest.")


def required_manifest(registry, tag):
    artifact = registry.manifest(tag)
    if artifact is None:
        raise RuntimeError(f"Published tag {tag} cannot be read back.")
    return artifact


def release_version(tag):
    match = STABLE.fullmatch(tag)
    return tuple(map(int, match.groups())) if match else None


def publish_dev(registry, push, is_tip, now=None, wait=time.sleep):
    now = now or (lambda: datetime.now(BEIJING))
    while True:
        current = now().astimezone(BEIJING)
        tag = current.strftime("dev%Y%m%d%H%M")
        if registry.manifest(tag) is None:
            break
        wait(60 - current.second - current.microsecond / 1_000_000)
    push(tag)
    artifact = required_manifest(registry, tag)
    if artifact.media_type not in IMAGE_MANIFEST_TYPES:
        raise RuntimeError("The checked build must publish a single-platform manifest.")
    if is_tip():
        registry.alias("devlatest", artifact)
    else:
        print("The checked revision is behind master. devlatest keeps its current digest.")
    print(f"{tag} {artifact.digest}")


def publish_release(registry, push, tag, revision):
    version = release_version(tag)
    if version is None:
        raise RuntimeError("Stable tag must use vMAJOR.MINOR.PATCH.")
    artifact = registry.manifest(tag)
    if artifact is None:
        push(tag)
        artifact = required_manifest(registry, tag)
    labels = registry.labels(artifact)
    if labels.get("org.opencontainers.image.version") != tag or labels.get("org.opencontainers.image.revision") != revision:
        raise RuntimeError(f"Published {tag} has a different version or source revision.")
    if not any(other is not None and other > version for other in map(release_version, registry.tags())):
        registry.alias("latest", artifact)
    else:
        print("A higher stable version is already published. latest keeps its current digest.")
    print(f"{tag} {artifact.digest}")


def main(local_image):
    repository = os.environ["GITHUB_REPOSITORY"]
    name = repository.lower()
    if name != "supercxyz/iread":
        raise RuntimeError("This publisher is scoped to SuPerCxyz/iRead.")
    ref = os.environ["GITHUB_REF"]
    revision = os.environ["SOURCE_REVISION"]
    actor = os.environ["GITHUB_ACTOR"]
    password = os.environ.pop("GHCR_TOKEN")
    if ref != "refs/heads/master" and (not ref.startswith("refs/tags/") or release_version(ref.removeprefix("refs/tags/")) is None):
        raise RuntimeError("Unsupported release ref.")
    registry = Registry(name, actor, password)

    def is_master_tip():
        api = f"https://api.github.com/repos/{repository}/git/ref/heads/master"
        body, _ = request(api, {"Authorization": f"Bearer {password}", "Accept": "application/vnd.github+json"})
        return json.loads(body)["object"]["sha"] == revision

    with TemporaryDirectory(prefix="iread-ghcr-") as config:
        env = dict(os.environ, DOCKER_CONFIG=config)
        subprocess.run(["docker", "login", "ghcr.io", "-u", actor, "--password-stdin"],
                       input=password, text=True, env=env, check=True, stdout=subprocess.DEVNULL)

        def push(tag):
            target = f"ghcr.io/{name}:{tag}"
            subprocess.run(["docker", "tag", local_image, target], env=env, check=True)
            subprocess.run(["docker", "push", target], env=env, check=True)

        if ref == "refs/heads/master":
            publish_dev(registry, push, is_master_tip)
        else:
            publish_release(registry, push, ref.removeprefix("refs/tags/"), revision)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except HTTPError as error:
        error.close()
        sys.exit(f"Container publication failed with HTTP {error.code}.")
    except URLError:
        sys.exit("Could not contact GitHub or the container registry.")
    except subprocess.CalledProcessError as error:
        sys.exit(f"Docker command failed during publication with exit status {error.returncode}.")
    except RuntimeError as error:
        sys.exit(str(error))
