from datetime import datetime, timezone
from email.message import Message
import json
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from publish_image import Manifest, Registry, publish_dev, publish_release, sha256


def artifact(name):
    body = name.encode()
    return Manifest(body, "application/vnd.oci.image.manifest.v1+json", sha256(body))


class RegistryFixture:
    def __init__(self):
        self.refs = {}
        self.frozen = {}
        self.pushed = []
        self.moved = []

    def manifest(self, tag):
        return self.refs.get(tag)

    def tags(self):
        return list(self.refs)

    def labels(self, manifest):
        return self.frozen[manifest.digest]

    def store(self, tag, version, revision):
        self.refs[tag] = current = artifact(f"{version}/{revision}")
        self.frozen[current.digest] = {
            "org.opencontainers.image.version": version,
            "org.opencontainers.image.revision": revision,
        }

    def push(self, tag):
        assert tag not in self.refs
        self.pushed.append(tag)
        self.store(tag, tag, "verified-revision")

    def alias(self, tag, manifest):
        self.refs[tag] = manifest
        self.moved.append(tag)


class PublicationPolicy(unittest.TestCase):
    def test_beijing_minute_collision_and_identical_alias(self):
        registry = RegistryFixture()
        registry.store("20261201-0101", "previous", "old-revision")
        days = iter(datetime(2026, 11, 30, 17, minute, second, tzinfo=timezone.utc) for minute, second in [(1, 59), (2, 0)])
        wait = Mock()
        publish_dev(registry, registry.push, lambda: True, lambda: next(days), wait)
        wait.assert_called_once_with(1)
        self.assertEqual(registry.pushed, ["20261201-0102"])
        self.assertEqual(registry.refs["dev-latest"].digest, registry.refs["20261201-0102"].digest)
        self.assertEqual(registry.refs["20261201-0101"], artifact("previous/old-revision"))
        self.assertNotIn("latest", registry.refs)

    def test_old_master_run_cannot_move_development_alias(self):
        registry = RegistryFixture()
        registry.store("dev-latest", "newer", "newer-revision")
        publish_dev(registry, registry.push, lambda: False, lambda: datetime(2026, 12, 1, tzinfo=timezone.utc))
        self.assertEqual(registry.refs["dev-latest"], artifact("newer/newer-revision"))
        self.assertEqual(registry.moved, [])
        self.assertEqual(registry.pushed, ["20261201-0800"])

    def test_development_preserves_legacy_and_release_tags(self):
        registry = RegistryFixture()
        for tag in ("dev202612291730", "devlatest", "v1.0.0", "latest"):
            registry.store(tag, tag, "previous-revision")
        previous = registry.refs.copy()
        publish_dev(registry, registry.push, lambda: True, lambda: datetime(2026, 12, 29, 9, 30, tzinfo=timezone.utc))
        self.assertEqual(registry.pushed, ["20261229-1730"])
        self.assertEqual(registry.moved, ["dev-latest"])
        for tag, manifest in previous.items():
            self.assertEqual(registry.refs[tag], manifest)

    def test_release_alias_ignores_non_stable_tags(self):
        registry = RegistryFixture()
        registry.store("v10.2.0-rc.1", "other", "other-revision")
        registry.store("dev-latest", "recent", "main-revision")
        publish_release(registry, registry.push, "v0.1.0", "verified-revision")
        self.assertEqual(registry.pushed, ["v0.1.0"])
        self.assertEqual(registry.refs["latest"].digest, registry.refs["v0.1.0"].digest)
        self.assertEqual(registry.refs["dev-latest"], artifact("recent/main-revision"))

    def test_retry_recovers_latest_using_already_published_artifact(self):
        registry = RegistryFixture()
        registry.store("v0.1.0", "v0.1.0", "verified-revision")
        previously_published = registry.refs["v0.1.0"]
        publish_release(registry, registry.push, "v0.1.0", "verified-revision")
        self.assertEqual(registry.pushed, [])
        self.assertEqual(registry.refs["latest"], previously_published)

    def test_old_stable_retry_cannot_move_alias_past_a_newer_fixed_tag(self):
        registry = RegistryFixture()
        registry.store("v2.2.0", "v2.2.0", "verified-revision")
        registry.store("v2.10.0", "v2.10.0", "newer-revision")
        publish_release(registry, registry.push, "v2.2.0", "verified-revision")
        self.assertEqual(registry.moved, [])
        self.assertEqual(registry.pushed, [])

    def test_tag_with_different_source_cannot_be_overwritten(self):
        registry = RegistryFixture()
        registry.store("v0.1.0", "v0.1.0", "another-revision")
        with self.assertRaisesRegex(RuntimeError, "different version or source revision"):
            publish_release(registry, registry.push, "v0.1.0", "verified-revision")
        self.assertEqual(registry.refs["v0.1.0"], artifact("v0.1.0/another-revision"))
        self.assertEqual((registry.pushed, registry.moved), ([], []))


class RegistryProtocol(unittest.TestCase):
    def client(self):
        with patch("publish_image.request", return_value=(b'{"token":"qa-token"}', Message())):
            return Registry("supercxyz/iread", "qa-actor", "qa-password")

    def test_only_404_is_treated_as_missing(self):
        registry = self.client()
        with patch("publish_image.request", side_effect=HTTPError("", 404, "not found", Message(), None)):
            self.assertIsNone(registry.manifest("v0.1.0"))
        with patch("publish_image.request", side_effect=HTTPError("", 403, "forbidden", Message(), None)):
            with self.assertRaises(HTTPError):
                registry.manifest("v0.1.0")

    def test_existing_oci_or_docker_index_is_never_overwritten(self):
        for media_type in ("application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"):
            with self.subTest(media_type=media_type):
                registry = self.client()
                body = b'{"schemaVersion":2,"manifests":[]}'
                headers = Message()
                headers["Content-Type"] = media_type
                headers["Docker-Content-Digest"] = sha256(body)
                push = Mock()
                with patch("publish_image.request", return_value=(body, headers)) as http:
                    with self.assertRaisesRegex(RuntimeError, "image index"):
                        publish_release(registry, push, "v0.1.0", "verified-revision")
                    push.assert_not_called()
                    http.assert_called_once()
                    self.assertIn(media_type, http.call_args.args[1]["Accept"])

    def test_alias_reuses_exact_manifest_bytes_and_digest(self):
        registry = self.client()
        source = artifact("manifest")
        read_back = Message()
        read_back["Content-Type"] = source.media_type
        read_back["Docker-Content-Digest"] = source.digest
        with patch("publish_image.request", side_effect=[(b"", Message()), (source.body, read_back)]) as http:
            registry.alias("latest", source)
            url, headers, method, uploaded = http.call_args_list[0].args
            self.assertTrue(url.endswith("/manifests/latest"))
            self.assertEqual((headers["Content-Type"], method, uploaded), (source.media_type, "PUT", source.body))

    def test_image_config_redirect_retrieves_bytes_without_registry_credentials(self):
        registry = self.client()
        config = b'{"config":{"Labels":{"org.opencontainers.image.revision":"valid"}}}'
        manifest = artifact(json.dumps({"config": {"digest": sha256(config)}}))
        headers = Message()
        headers["Location"] = "https://pkg-containers.githubusercontent.com/verified-image-config"
        with patch("publish_image.request", side_effect=[HTTPError("", 307, "redirect", headers, None), (config, Message())]) as http:
            self.assertEqual(registry.labels(manifest)["org.opencontainers.image.revision"], "valid")
            self.assertEqual(http.call_args_list[1].args, (headers["Location"],))

    def test_stable_versions_can_be_found_beyond_first_registry_page(self):
        registry = self.client()
        page = Message()
        page["Link"] = '</v2/supercxyz/iread/tags/list?n=100&last=20261201-0800>; rel="next"'
        with patch("publish_image.request", side_effect=[(b'{"tags":["20261201-0800"]}', page),
                                                        (b'{"tags":["v2.1.0"]}', Message())]) as http:
            self.assertEqual(list(registry.tags()), ["20261201-0800", "v2.1.0"])
            self.assertEqual(http.call_count, 2)


if __name__ == "__main__":
    unittest.main()
