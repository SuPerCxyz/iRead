#!/usr/bin/env node

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { once } from "node:events"
import { access, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { chromium } from "playwright"

const binary = process.env.IREAD_OIDC_TEST_BINARY
const webDir = process.env.IREAD_OIDC_TEST_WEB_DIR
assert.ok(binary && webDir && isAbsolute(binary) && isAbsolute(webDir), "需要测试二进制和 Web 产物的绝对路径")
await access(binary)
await access(join(webDir, "index.html"))

const mockClientId = "iread-browser-test"
const mockSecret = randomUUID()
const subject = "synthetic-administrator"
const accessToken = "synthetic-provider-access-token"
const password = randomUUID()
const callbackPath = "/api/v1/auth/oidc/callback"
const target = "/library?format=epub#oidc-test"
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" }
const grants = new Map()
let discoveryAvailable = true
let lastCallback = ""
let tokenRequests = 0
let mockError

function writeJson(response, data) {
  response.writeHead(200, { "Content-Type": "application/json" })
  response.end(JSON.stringify(data))
}

function signIdentity(grant) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url")
  const encoded = [
    encode({ alg: "RS256", kid: jwk.kid }),
    encode({
      iss: issuer, aud: mockClientId, sub: grant.subject, nonce: grant.query.get("nonce"),
      iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60,
    }),
  ].join(".")
  return encoded + "." + sign("RSA-SHA256", Buffer.from(encoded), privateKey).toString("base64url")
}

async function simulateIdentityProvider(request, response) {
  const { pathname, searchParams: query } = new URL(request.url, issuer)
  switch (pathname) {
    case "/.well-known/openid-configuration":
      if (!discoveryAvailable) {
        response.writeHead(503).end("private mock error")
        return
      }
      writeJson(response, {
        issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys", id_token_signing_alg_values_supported: ["RS256"],
      })
      return
    case "/keys":
      writeJson(response, { keys: [jwk] })
      return
    case "/authorize": {
      assert.equal(query.get("redirect_uri"), base + callbackPath)
      assert.equal(query.get("client_id"), mockClientId)
      assert.equal(query.get("response_type"), "code")
      assert.equal(query.get("code_challenge_method"), "S256")
      assert.ok(query.get("state") && query.get("nonce") && query.get("code_challenge"))
      const id = randomUUID()
      grants.set(id, { query })
      const links = [["allow", "允许授权"], ["wrong", "使用其他身份"], ["deny", "取消授权"]]
      const page = links.map(([decision, label]) => '<a href="/decision?id=' + id + '&amp;decision=' + decision + '">' + label + "</a>").join("<br>")
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page)
      return
    }
    case "/decision": {
      const id = query.get("id")
      const grant = grants.get(id)
      assert.ok(grant)
      const destination = new URL(grant.query.get("redirect_uri"))
      destination.searchParams.set("state", grant.query.get("state"))
      const decision = query.get("decision")
      if (decision === "deny") {
        grants.delete(id)
        destination.searchParams.set("error", "access_denied")
        destination.searchParams.set("error_description", "private mock cancellation")
      } else {
        grant.subject = decision === "allow" ? subject : "other-subject"
        destination.searchParams.set("code", id)
      }
      lastCallback = destination.href
      response.writeHead(302, { Location: lastCallback }).end()
      return
    }
    case "/token": {
      assert.equal(request.method, "POST")
      tokenRequests += 1
      let encodedBody = ""
      request.setEncoding("utf8")
      for await (const chunk of request) encodedBody += chunk
      const form = new URLSearchParams(encodedBody)
      assert.ok((request.headers.authorization === "Basic " + Buffer.from(mockClientId + ":" + mockSecret).toString("base64")) ||
        (form.get("client_id") === mockClientId && form.get("client_secret") === mockSecret))
      const code = form.get("code")
      const grant = grants.get(code)
      assert.ok(grant)
      grants.delete(code)
      assert.equal(form.get("redirect_uri"), grant.query.get("redirect_uri"))
      assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), grant.query.get("code_challenge"))
      writeJson(response, { id_token: signIdentity(grant), token_type: "Bearer", access_token: accessToken })
      return
    }
    default:
      response.writeHead(404).end()
  }
}

async function listen(server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return server.address().port
}

const idp = createServer((request, response) => {
  void simulateIdentityProvider(request, response).catch(error => {
    mockError ??= error
    if (!response.headersSent) response.writeHead(500)
    response.end()
  })
})
const reservation = createServer()
const appPort = await listen(reservation)
await new Promise(resolve => reservation.close(resolve))
const issuer = "http://localhost:" + await listen(idp)
const base = "http://127.0.0.1:" + appPort
const workspace = await mkdtemp(join(tmpdir(), "iread-oidc-browser-"))
let browser
let app

try {
  app = spawn(binary, [], {
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      IREAD_ADDR: "127.0.0.1:" + appPort, IREAD_ENV: "development",
      IREAD_PUBLIC_ORIGIN: base, IREAD_WEB_DIR: webDir,
      IREAD_BOOKS_DIR: join(workspace, "books"), IREAD_DB_DIR: join(workspace, "db"),
      IREAD_CACHE_DIR: join(workspace, "cache"), IREAD_METADATA_AUTO: "off", IREAD_PDF_COVER: "off",
      IREAD_OIDC_ENABLED: "on", IREAD_OIDC_ISSUER: issuer, IREAD_OIDC_CLIENT_ID: mockClientId,
      IREAD_OIDC_CLIENT_SECRET: mockSecret, IREAD_OIDC_SUBJECT: subject,
    },
  })
  await once(app, "spawn")
  const readyUntil = Date.now() + 12_000
  for (;;) {
    const health = await fetch(base + "/healthz", { signal: AbortSignal.timeout(1500) }).catch(() => null)
    if (health?.ok) break
    assert.ok(app.exitCode === null && Date.now() < readyUntil, "独立 iRead 未启动")
    await delay(100)
  }
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const context = await browser.newContext({ baseURL: base })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const oidcButton = page.getByRole("button", { name: "使用 OIDC 登录", exact: true })
  const loginHeading = page.getByRole("heading", { name: "登录 iRead", exact: true })
  const localPassword = page.getByLabel("密码", { exact: true })
  const logoutButton = page.getByRole("button", { name: "退出登录", exact: true })
  const callbackError = page.getByText("OIDC 登录未完成。请重试或使用密码登录。", { exact: true })
  const isAtTarget = url => url.pathname === "/library" && url.searchParams.get("format") === "epub" && url.hash === "#oidc-test"

  await page.goto(target)
  await page.getByRole("heading", { name: "初始化 iRead", exact: true }).waitFor()
  assert.equal(await oidcButton.count(), 0)
  await localPassword.fill(password)
  await page.getByLabel("确认密码", { exact: true }).fill(password)
  await page.getByRole("button", { name: "设置密码并进入", exact: true }).click()
  await logoutButton.waitFor()
  await logoutButton.click()
  await loginHeading.waitFor()

  await oidcButton.click()
  await page.getByRole("link", { name: "取消授权" }).click()
  await callbackError.waitFor()
  assert.equal(tokenRequests, 0)
  assert.equal(new URL(page.url()).searchParams.get("error_description"), null)

  await oidcButton.click()
  await page.getByRole("link", { name: "使用其他身份" }).click()
  await callbackError.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 401)
  const replay = await context.request.get(lastCallback, { maxRedirects: 0 })
  assert.equal(replay.status(), 303)
  assert.equal(replay.headers()["set-cookie"], undefined)
  assert.equal(tokenRequests, 1)

  await oidcButton.click()
  await page.getByRole("link", { name: "允许授权" }).click()
  await page.waitForURL(isAtTarget)
  await logoutButton.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 200)
  const sessionCookie = (await context.cookies(base)).find(cookie => cookie.name === "iread_session")
  assert.ok(sessionCookie?.httpOnly && sessionCookie.sameSite === "Lax")
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.ok(!storage.includes(mockSecret) && !storage.includes(accessToken))
  await logoutButton.click()
  await loginHeading.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 401)

  discoveryAvailable = false
  await oidcButton.click()
  await page.getByText("暂时无法开始 OIDC 登录。请重试或使用密码登录。", { exact: true }).waitFor()
  await localPassword.fill(password)
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await logoutButton.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 200)
  assert.equal(mockError, undefined)
  console.log("OIDC 定向浏览器通过：初始化、跨站授权、取消、错误身份、重放、原页、退出、密码回退")
} finally {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null) {
    const ended = once(app, "exit")
    app.kill("SIGTERM")
    await Promise.race([ended, delay(4000, undefined, { ref: false })])
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGKILL")
      await ended
    }
  }
  idp.closeAllConnections()
  await new Promise(resolve => idp.close(resolve))
  await rm(workspace, { force: true, recursive: true })
}
