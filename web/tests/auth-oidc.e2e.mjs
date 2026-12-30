#!/usr/bin/env node

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { once } from "node:events"
import { access, mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { chromium } from "playwright"
import { accountMenuButton, AuthedApi, logoutFromMenu } from "./auth-helpers.mjs"
import { verifyInstalledNavigation, verifyNavigation } from "./app-navigation.mjs"

const binary = process.env.IREAD_OIDC_TEST_BINARY
const previousBinary = process.env.IREAD_OIDC_LEGACY_BINARY
const webDir = process.env.IREAD_OIDC_TEST_WEB_DIR
assert.ok(binary && webDir && isAbsolute(binary) && isAbsolute(webDir), "需要测试二进制和 Web 产物的绝对路径")
await access(binary)
if (previousBinary) {
  assert.ok(isAbsolute(previousBinary))
  await access(previousBinary)
}
await access(join(webDir, "index.html"))

const mockClientId = "iread-browser-test"
const mockSecret = randomUUID()
const subject = "synthetic-administrator"
const accessToken = "synthetic-provider-access-token"
const password = randomUUID()
const username = "松岛读者LongUnbrokenAccountNameForNarrowScreens"
const picturePath = "/api/users/" + subject + "/profile-picture.png"
const image = await readFile(join(webDir, "pwa-64x64.png"))
const updatedImage = await readFile(join(webDir, "maskable-icon-512x512.png"))
let updated = false
let pictureRequests = 0
let brokenImage = false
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
      preferred_username: updated ? "海边来信" : username, name: "松岛", picture: issuer + picturePath,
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
    case picturePath:
      assert.ok(!request.headers.authorization && !request.headers.cookie)
      pictureRequests++
      response.writeHead(200, { "Content-Type": "image/png" }).end(brokenImage ? "invalid" : updated ? updatedImage : image)
      return
    case "/keys":
      writeJson(response, { keys: [jwk] })
      return
    case "/authorize": {
      assert.equal(query.get("redirect_uri"), base + callbackPath)
      assert.equal(query.get("client_id"), mockClientId)
      assert.equal(query.get("response_type"), "code")
      assert.ok(query.get("scope").split(" ").includes("profile"))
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

const setupToken = randomUUID()

async function stopApp() {
  if (app && app.exitCode === null && app.signalCode === null) {
    const ended = once(app, "exit")
    app.kill("SIGTERM")
    await Promise.race([ended, delay(4000, undefined, { ref: false })])
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGKILL")
      await ended
    }
  }
}

async function status() {
  const response = await fetch(base + "/api/v1/auth/status")
  assert.equal(response.status, 200)
  return (await response.json()).data
}

async function startApp(folder = "main", mode = "on", executable = binary) {
  await stopApp()
  const root = join(workspace, folder)
  app = spawn(executable, [], {
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      IREAD_ADDR: "127.0.0.1:" + appPort, IREAD_ENV: "development",
      IREAD_PUBLIC_ORIGIN: base, IREAD_WEB_DIR: webDir,
      IREAD_BOOKS_DIR: join(root, "books"), IREAD_DB_DIR: join(root, "db"),
      IREAD_CACHE_DIR: join(root, "cache"), IREAD_METADATA_AUTO: "off", IREAD_PDF_COVER: "off",
      IREAD_SETUP_TOKEN: setupToken, IREAD_OIDC_ENABLED: mode === "off" ? "off" : "on", IREAD_OIDC_ISSUER: issuer, IREAD_OIDC_CLIENT_ID: mockClientId,
      IREAD_OIDC_CLIENT_SECRET: mockSecret, IREAD_OIDC_SUBJECT: mode === "broken" ? "" : subject,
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
}

const avatar = "/api/v1/auth/avatar"
const sessions = "/api/v1/auth/sessions"

async function imageDigest(context) {
  const response = await context.request.get(avatar)
  assert.equal(response.status(), 200)
  assert.match(response.headers()["cache-control"], /no-store/)
  assert.equal(response.headers()["cross-origin-resource-policy"], "same-origin")
  assert.equal(response.headers()["content-type"], "image/png")
  return createHash("sha256").update(await response.body()).digest("hex")
}

async function loadedAvatar(page, name) {
  await page.getByRole("button", { name: "账号菜单，" + name, exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector(".iread-account-trigger img")?.naturalWidth > 0)
}

async function verifyAvatarRecovery(context) {
  // 只在当前页面拦截头像。登录、会话校验与恢复后的图片都走真实服务。
  const probe = await browser.newPage({ baseURL: base, storageState: await context.storageState(), serviceWorkers: "block" })
  try {
    probe.setDefaultTimeout(8000)
    let attempts = 0
    let fail = true
    await probe.route("**" + avatar, route => {
      attempts++
      return fail ? route.fulfill({ status: 503, body: "" }) : route.continue()
    })
    await probe.goto("/library")
    const initial = accountMenuButton(probe).getByText("松", { exact: true })
    await initial.waitFor()
    fail = false
    await loadedAvatar(probe, username)
    assert.equal(attempts, 2)
    fail = true
    attempts = 0
    await probe.reload()
    await initial.waitFor()
    // 覆盖两次自动退避并观察其后的静止期。
    await delay(5600)
    assert.equal(attempts, 3)
    await initial.waitFor()
    fail = false
    await probe.evaluate(() => {
      window.dispatchEvent(new Event("online"))
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
    })
    await loadedAvatar(probe, username)
    assert.equal(attempts, 4)
  } finally {
    await probe.close()
  }
}

async function verifyPersistentProfile(other) {
  const open = async () => {
    const context = await chromium.launchPersistentContext(join(workspace, "mobile-profile"), {
      baseURL: base, executablePath: process.env.CHROME_PATH,
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    })
    context.setDefaultTimeout(12000)
    await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    return context
  }
  const login = async page => {
    await page.getByRole("button", { name: "使用 OIDC 登录", exact: true }).click()
    await page.getByRole("link", { name: "允许授权" }).click()
    await loadedAvatar(page, updated ? "海边来信" : username)
  }
  let mobile = await open()
  try {
    let page = await mobile.newPage()
    await page.goto(target)
    await login(page)
    const original = await imageDigest(mobile)
    const cookie = async () => (await mobile.cookies(base)).find(item => item.name === "iread_session")?.value
    const session = await cookie()
    assert.ok(session)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const count = tokenRequests
    const pictures = pictureRequests
    await mobile.close()
    // 重启服务并关闭身份提供方的发现入口。重新启动浏览器进程，不注入 Cookie。
    discoveryAvailable = false
    await startApp()
    mobile = await open()
    page = await mobile.newPage()
    await page.goto(target)
    await loadedAvatar(page, username)
    assert.ok(await cookie() === session)
    assert.equal(await imageDigest(mobile), original)
    await page.reload()
    await loadedAvatar(page, username)
    await loadedAvatar(other, username)
    assert.equal(tokenRequests, count)
    assert.equal(pictureRequests, pictures)
    assert.deepEqual(await page.evaluate(async () => {
      const paths = []
      for (const name of await caches.keys()) {
        for (const req of await (await caches.open(name)).keys()) {
          if (new URL(req.url).pathname.startsWith("/api/v1/auth/")) paths.push(new URL(req.url).pathname)
        }
      }
      return paths
    }), [])
    discoveryAvailable = true
    const loginForm = page.getByRole("button", { name: "使用 OIDC 登录", exact: true })
    await logoutFromMenu(page)
    await loginForm.waitFor()
    assert.equal((await mobile.request.get(avatar)).status(), 401)
    updated = true
    await login(page)
    assert.notEqual(await imageDigest(mobile), original)
    assert.ok(await cookie() !== session)
    await other.reload()
    await loadedAvatar(other, username)
    assert.equal(await imageDigest(other.context()), original)
    const current = (await (await mobile.request.get(sessions)).json()).data.items.find(row => row.current)
    const api = new AuthedApi(other.context().request, base)
    assert.equal((await api.requestJson("DELETE", sessions + "/" + current.id)).status, 204)
    assert.equal((await mobile.request.get(avatar)).status(), 401)
    await page.reload()
    await loginForm.waitFor()
    assert.equal(await accountMenuButton(page).count(), 0)
    assert.equal(await imageDigest(other.context()), original)
    console.log("PASS 独立窗口模拟、完整关闭与服务重启、原会话恢复、重登更新、会话隔离和撤销")
  } finally {
    discoveryAvailable = true
    updated = false
    await mobile.close()
  }
}

try {
  await startApp()
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const context = await browser.newContext({ baseURL: base })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const oidcButton = page.getByRole("button", { name: "使用 OIDC 登录", exact: true })
  const loginHeading = page.getByRole("heading", { name: "登录 iRead", exact: true })
  const localPassword = page.getByLabel("密码", { exact: true })
  const accountButton = accountMenuButton(page)
  const callbackError = page.getByText("OIDC 登录未完成。请重试。", { exact: true })
  const isAtTarget = url => url.pathname === "/library" && url.searchParams.get("format") === "epub" && url.hash === "#oidc-test"

  await page.goto(target)
  await page.getByRole("heading", { name: "初始化 iRead", exact: true }).waitFor()
  const token = page.getByLabel("安装令牌", { exact: true })
  const retry = page.getByRole("button", { name: "重新检查登录状态" })
  await oidcButton.waitFor()
  assert.equal(await localPassword.count() + await token.count(), 0)
  discoveryAvailable = false
  await oidcButton.click()
  await page.getByText("暂时无法开始 OIDC 登录。请重试。", { exact: true }).waitFor()
  assert.equal((await status()).initialized, false)
  discoveryAvailable = true

  await oidcButton.click()
  await page.getByRole("link", { name: "取消授权" }).click()
  await callbackError.waitFor()
  assert.equal(tokenRequests, 0)
  assert.equal((await status()).initialized, false)
  assert.equal(new URL(page.url()).searchParams.get("error_description"), null)

  await oidcButton.click()
  await page.getByRole("link", { name: "使用其他身份" }).click()
  await callbackError.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 401)
  const replay = await context.request.get(lastCallback, { maxRedirects: 0 })
  assert.equal(replay.status(), 303)
  assert.equal(replay.headers()["set-cookie"], undefined)
  assert.equal(tokenRequests, 1)
  assert.equal((await status()).initialized, false)

  await oidcButton.click()
  await page.getByRole("link", { name: "允许授权" }).click()
  await page.waitForURL(isAtTarget)
  await accountButton.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 200)
  const sessionCookie = (await context.cookies(base)).find(cookie => cookie.name === "iread_session")
  assert.ok(sessionCookie?.httpOnly && sessionCookie.sameSite === "Lax")
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.ok(!storage.includes(mockSecret) && !storage.includes(accessToken) && !storage.includes(username))
  assert.equal((await status()).initialized, true)
  assert.equal((await status()).passwordConfigured, false)
  await page.reload()
  await accountButton.waitFor()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await verifyPersistentProfile(page)
  await verifyAvatarRecovery(context)
  const pdfId = await verifyNavigation(page, username)
  await verifyInstalledNavigation(browser, context, base, username, pdfId)
  await page.goto(target)
  await accountButton.waitFor()
  await context.setOffline(true)
  await page.goto("/library?downloaded=1")
  await page.getByRole("heading", { name: "已下载", exact: true }).waitFor()
  await context.setOffline(false)
  await page.goto(target)
  await logoutFromMenu(page)
  await loginHeading.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 401)
  assert.equal(await localPassword.count(), 0)

  assert.equal((await context.request.get("/api/v1/auth/avatar")).status(), 401)
  await startApp("main", "off")
  await oidcButton.click()
  await page.getByText(/请恢复服务端 OIDC 配置/).waitFor()
  assert.equal(await oidcButton.count() + await localPassword.count() + await token.count(), 0)
  await startApp()
  brokenImage = true
  await retry.click()
  await oidcButton.click()
  await page.getByRole("link", { name: "允许授权" }).click()
  await accountButton.waitFor()

  const account = "/settings?group=account"
  const openForm = tab => tab.getByRole("button", { name: "设置本地密码", exact: true })
  const save = tab => tab.getByRole("button", { name: "保存本地密码", exact: true })
  const field = tab => tab.locator("input#local-password")
  const confirmation = tab => tab.getByLabel("确认本地密码", { exact: true })
  await accountButton.getByText("松", { exact: true }).waitFor()
  brokenImage = false
  await accountButton.press("Enter")
  await page.getByRole("menuitem", { name: "账号设置" }).press("Enter")
  await page.waitForURL(account)
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-route-heading"))
  await openForm(page).click()
  await field(page).fill("short")
  await save(page).click()
  await page.getByText("密码至少需要 10 个字符。", { exact: true }).waitFor()
  await field(page).fill(password)
  await save(page).click()
  await page.getByText("两次输入的密码不一致。", { exact: true }).waitFor()
  page.once("dialog", dialog => dialog.accept())
  await page.getByRole("button", { name: "取消", exact: true }).click()
  await openForm(page).click()
  assert.ok(await field(page).inputValue() === "")

  const other = await context.newPage()
  await other.goto(account)
  await openForm(other).click()
  const otherPassword = randomUUID()
  await field(other).fill(otherPassword)
  await confirmation(other).fill(otherPassword)
  await field(page).fill(password)
  await confirmation(page).fill(password)
  await save(page).click()
  await page.getByText("已设置本地密码。下次也可以使用密码登录。").waitFor()
  assert.equal((await status()).passwordConfigured, true)
  await save(other).click()
  await other.getByText("本地密码已在其他页面设置，本次未覆盖。").waitFor()
  await other.close()
  const saved = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))
  assert.ok(!saved.includes(password))
  await page.reload()
  await page.getByRole("heading", { name: "账号与登录" }).first().waitFor()
  assert.equal(await openForm(page).count(), 0)
  await page.goto(target)
  await logoutFromMenu(page)
  await loginHeading.waitFor()

  discoveryAvailable = false
  await oidcButton.click()
  await page.getByText("暂时无法开始 OIDC 登录。请重试或使用密码登录。", { exact: true }).waitFor()
  await localPassword.fill(password)
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await accountButton.waitFor()
  assert.equal((await context.request.get("/api/v1/settings/appearance")).status(), 200)
  await logoutFromMenu(page)
  await loginHeading.waitFor()
  discoveryAvailable = true

  const startLegacy = mode => startApp("legacy", mode, previousBinary ?? binary)
  await startLegacy("broken")
  await page.reload()
  await page.getByText(/OIDC 配置有误。请检查服务端配置/).waitFor()
  assert.equal(await oidcButton.count() + await localPassword.count() + await token.count(), 0)
  await startLegacy("off")
  await retry.click()
  await token.waitFor()
  assert.equal(await oidcButton.count(), 0)
  const setup = async value => {
    await localPassword.fill(password)
    await page.getByLabel("确认密码", { exact: true }).fill(password)
    await token.fill(value)
    await page.getByRole("button", { name: "设置密码并进入", exact: true }).click()
  }
  await startLegacy("on")
  await setup(setupToken)
  await oidcButton.waitFor()
  assert.equal((await status()).initialized, false)
  await startLegacy("off")
  await page.reload()
  await setup(randomUUID())
  await page.getByText("安装令牌不正确", { exact: true }).waitFor()
  assert.equal((await status()).initialized, false)
  await setup(setupToken)
  await logoutFromMenu(page)
  await loginHeading.waitFor()
  assert.equal(await oidcButton.count(), 0)
  await startLegacy("on")
  await page.reload()
  await localPassword.waitFor()
  await oidcButton.click()
  await page.getByRole("link", { name: "允许授权" }).click()
  await accountButton.waitFor()
  assert.equal((await status()).passwordConfigured, true)
  // 可选的真实旧库升级分支。0033 混合认证会话无持久资料，不能猜测身份。
  await startApp("legacy")
  await page.reload()
  if (previousBinary) {
    await accountButton.click()
    await page.getByText("登录方式未知").waitFor()
    await page.getByText("重新使用 OIDC 登录可刷新账号资料。").waitFor()
    assert.equal(await accountButton.locator("img").count(), 0)
    assert.equal((await context.request.get(avatar)).status(), 404)
    console.log("PASS 0033 会话升级后提示重新登录")
  } else {
    await loadedAvatar(page, username)
    await accountButton.click()
    await page.getByRole("menu").getByText("OIDC 登录").waitFor()
    console.log("未提供 IREAD_OIDC_LEGACY_BINARY，跳过真实旧库升级分支")
  }
  await page.keyboard.press("Escape")
  await logoutFromMenu(page)
  await loginHeading.waitFor()
  await localPassword.fill(password)
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await accountButton.waitFor()
  await accountButton.click()
  await page.getByText("本地密码登录").waitFor()
  await page.getByRole("menu").getByText("管理员", { exact: true }).waitFor()
  assert.equal(await accountButton.locator("img").count(), 0)
  assert.equal((await context.request.get(avatar)).status(), 404)
  assert.equal(mockError, undefined)
  console.log("OIDC 定向浏览器通过：首次授权、拒绝、错误身份、重放、原页与离线、退出、配置切换、补设与并发、密码回退、安装令牌、已有管理员")
} finally {
  await browser?.close()
  await stopApp()
  idp.closeAllConnections()
  await new Promise(resolve => idp.close(resolve))
  await rm(workspace, { force: true, recursive: true })
}
