import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key3 of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key3) && key3 !== except)
        __defProp(to, key3, { get: () => from[key3], enumerable: !(desc = __getOwnPropDesc(from, key3)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// tools/catalog-public-key.json
var require_catalog_public_key = __commonJS({
  "tools/catalog-public-key.json"(exports, module) {
    module.exports = { spkiBase64: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUMZGx+LX3VIOaOiXao0ppddS+WN8QAcG2oj4luaBsa5WpJaB7qd6uzNySHITefQIEeP0z3zSDVxjU9O1xVIBKQ==" };
  }
});

// tools/catalog-signature.cjs
var require_catalog_signature = __commonJS({
  "tools/catalog-signature.cjs"(exports, module) {
    var { createPrivateKey, createPublicKey: createPublicKey3, sign, verify: verify3 } = __require("node:crypto");
    var { readFileSync: readFileSync2 } = __require("node:fs");
    var { isDeepStrictEqual } = __require("node:util");
    var { spkiBase64 } = require_catalog_public_key();
    var protocol = "mmm-mod-catalog-v1";
    var MAX_CATALOG_BYTES2 = 8 * 1024 * 1024;
    var productionKey = createPublicKey3({ key: Buffer.from(spkiBase64, "base64"), format: "der", type: "spki" });
    var decoder = new TextDecoder("utf-8", { fatal: true });
    var object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    function validateCatalog(catalog) {
      if (!object(catalog) || Object.hasOwn(catalog, "catalogSigned") || !Array.isArray(catalog.mods) || catalog.mods.length > 1e3 || typeof catalog.updatedAt !== "string" || !Number.isFinite(Date.parse(catalog.updatedAt))) throw Error("invalid_catalog");
      const ids = /* @__PURE__ */ new Set();
      for (const mod of catalog.mods) {
        if (!object(mod) || typeof mod.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(mod.id) || ids.has(mod.id) || typeof mod.sha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(mod.sha256))
          throw Error("invalid_catalog");
        ids.add(mod.id);
      }
    }
    function parse2(bytes) {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_CATALOG_BYTES2)
        throw Error("invalid_catalog");
      const document = JSON.parse(decoder.decode(bytes));
      if (!object(document)) throw Error("invalid_catalog");
      return document;
    }
    function verifyCatalog2(bytes, key3 = productionKey) {
      const { catalogSigned, ...publicCatalog2 } = parse2(bytes);
      if (!object(catalogSigned) || typeof catalogSigned.payload !== "string" || typeof catalogSigned.signature !== "string" || catalogSigned.signature.length !== 88) throw Error("invalid_catalog_signature");
      const payload = Buffer.from(catalogSigned.payload, "base64");
      const signature = Buffer.from(catalogSigned.signature, "base64");
      if (signature.length !== 64 || payload.toString("base64") !== catalogSigned.payload || signature.toString("base64") !== catalogSigned.signature || !verify3("sha256", payload, { key: key3, dsaEncoding: "ieee-p1363" }, signature))
        throw Error("invalid_catalog_signature");
      const { format, catalog } = parse2(payload);
      if (format !== protocol || !isDeepStrictEqual(catalog, publicCatalog2)) throw Error("invalid_catalog_signature");
      validateCatalog(catalog);
      return catalog;
    }
    function signCatalog(input, privateKey, publicKey = productionKey) {
      const catalog = parse2(input);
      validateCatalog(catalog);
      if (!createPublicKey3(privateKey).equals(publicKey) || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")
        throw Error("catalog_signing_key_mismatch");
      const payload = Buffer.from(JSON.stringify({ format: protocol, catalog }));
      const envelope = {
        payload: payload.toString("base64"),
        signature: sign("sha256", payload, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64")
      };
      const bytes = Buffer.from(JSON.stringify({ ...catalog, catalogSigned: envelope }, null, 2) + "\n");
      verifyCatalog2(bytes, publicKey);
      return bytes;
    }
    if (__require.main === module) {
      try {
        const input = readFileSync2(0);
        if (process.argv[2] === "--verify") {
          verifyCatalog2(input);
        } else if (process.argv[2] === "--sign" && process.env.AUTHOR_CATALOG_SIGNING_KEY) {
          const key3 = createPrivateKey({
            key: Buffer.from(process.env.AUTHOR_CATALOG_SIGNING_KEY, "base64"),
            type: "pkcs8",
            format: "der"
          });
          process.stdout.write(signCatalog(input, key3));
        } else throw Error("catalog_signing_configuration");
      } catch {
        console.error("Catalog signature could not be confirmed");
        process.exitCode = 1;
      }
    }
    module.exports = { signCatalog, verifyCatalog: verifyCatalog2, MAX_CATALOG_BYTES: MAX_CATALOG_BYTES2 };
  }
});

// website/tools/publish-mod-catalog.mjs
import assert7 from "node:assert/strict";
import { createHash as createHash4, randomUUID as randomUUID2 } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join as join2, resolve as resolve3 } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir as mkdir2, readFile as readFile3, writeFile as writeFile2, rm, open as open2, unlink as unlink2 } from "node:fs/promises";

// website/tools/bounded-download.mjs
var publicHosts = /* @__PURE__ */ new Set(["raw.githubusercontent.com", "api.github.com", "mmm-mirror-1312774738.cos.ap-shanghai.myqcloud.com"]);
async function fetchBytes(url, limit, fetcher = fetch, releaseAttachment = false) {
  const parsed = new URL(url);
  const hostedCatalog = parsed.origin === "https://mechamods.cn" && /^\/(?:data\/(?:mod-catalog\.json|site-data\.js)|assets\/catalog\/[a-f0-9]{64}\.(?:png|jpg))$/.test(parsed.pathname);
  const githubAsset = releaseAttachment && /^https:\/\/github\.com\/llxlzx\/MechabellumModManager\/releases\/download\/v\d+\.\d+\.\d+\/latest\.json$/.test(parsed.href);
  if (parsed.protocol !== "https:" || !(publicHosts.has(parsed.hostname) || githubAsset || hostedCatalog) || parsed.username || parsed.password || parsed.port && parsed.port !== "443" || parsed.hash || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error("Untrusted public data request");
  }
  const options = {
    redirect: githubAsset ? "manual" : "error",
    signal: AbortSignal.timeout(3e4),
    headers: { "User-Agent": "MechabellumModManager-WebsiteData/1.1", Accept: "application/json,image/png" }
  };
  let expectedUrl = parsed.href;
  let response = await fetcher(expectedUrl, options);
  if (githubAsset && [301, 302, 303, 307, 308].includes(response.status)) {
    const location2 = response.headers.get("location");
    await response.body?.cancel();
    const destination = new URL(location2 || "", expectedUrl);
    if (destination.origin !== "https://release-assets.githubusercontent.com" || destination.username || destination.password || destination.hash || !destination.pathname.startsWith("/github-production-release-asset/")) throw new Error("Untrusted release asset redirect");
    expectedUrl = destination.href;
    response = await fetcher(expectedUrl, { ...options, redirect: "error" });
  }
  if (!response.ok || response.redirected || response.url && response.url !== expectedUrl) {
    await response.body?.cancel();
    throw new Error("Public data request failed");
  }
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    await response.body?.cancel();
    throw new Error("Public data exceeds size limit");
  }
  if (!response.body) throw new Error("Public data response has no body");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Public data exceeds size limit");
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } catch (error) {
    await reader.cancel().catch(() => {
    });
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// website/tools/sync-mod-catalog.mjs
import assert5 from "node:assert/strict";
import { createHash as createHash2, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile as readFile2, rename, unlink, writeFile } from "node:fs/promises";
import { basename as basename2, join, resolve as resolve2, dirname as dirname2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// website/tools/check-release-snapshot.mjs
import assert4 from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// website/tools/manager-release.mjs
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";

// website/app.js
(function(global) {
  "use strict";
  const activeLanguage = () => global.MMMi18n?.lang || "zh-CN";
  function h(source, params = {}) {
    const translation = global.MMMHomeMessages?.[activeLanguage()]?.[source] ?? source;
    return translation.replace(/\{(\w+)\}/g, (key3, name) => Object.hasOwn(params, name) ? String(params[name]) : key3);
  }
  const CATEGORY_NAMES = Object.freeze({
    OverlayUI: "\u754C\u9762\u53E0\u52A0",
    QoL: "\u4FBF\u5229\u5DE5\u5177",
    CombatAssist: "\u6218\u6597\u8F85\u52A9",
    Economy: "\u7ECF\u6D4E\u5DE5\u5177",
    ReplayDebug: "\u56DE\u653E\u8C03\u8BD5"
  });
  const GUIDE_TABS = /* @__PURE__ */ new Set(["install", "daily", "troubleshoot", "authors"]);
  const PAGE_SIZE = 6;
  const text = (value, limit = 3e4) => typeof value === "string" ? value.slice(0, limit) : "";
  const list = (value, limit = 40) => Array.isArray(value) ? value.slice(0, limit).filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [];
  function releaseNoteLines(release, language = activeLanguage()) {
    const sections = /* @__PURE__ */ new Map();
    let activeNotes = null;
    for (const line of text(release?.body).split(/\r?\n/)) {
      const heading = /^## (zh-CN|en|de|ja|ru)$/.exec(line.trim());
      if (heading) {
        if (sections.has(heading[1])) return list(release?.notes, 60).map((note) => h(note));
        activeNotes = [];
        sections.set(heading[1], activeNotes);
      } else if (/^#{1,6}\s/.test(line)) {
        activeNotes = null;
      } else if (activeNotes && line.startsWith("- ")) {
        activeNotes.push(line.slice(2));
      }
    }
    const localized = list(sections.get(language) || sections.get("zh-CN"), 60);
    if (localized.length) return localized;
    return list(release?.notes, 60).map((note) => h(note));
  }
  function normalizeText(value) {
    return text(value).normalize("NFKC").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase(activeLanguage()).trim();
  }
  function categoryName(value) {
    return CATEGORY_NAMES[value] ? h(CATEGORY_NAMES[value]) : text(value, 80) || h("\u672A\u5206\u7C7B");
  }
  function installerUrl(download, version) {
    if (!download || typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) return null;
    if (download.edition !== "cn" && download.edition !== "global") return null;
    const suffix = download.edition === "cn" ? "CN" : "Global";
    const filename = `MechabellumModManager_Setup_v${version}_${suffix}.exe`;
    const github2 = `https://github.com/llxlzx/MechabellumModManager/releases/download/v${version}/${filename}`;
    if (download.url === github2) return github2;
    const mirror3 = `https://mmm-mirror-1312774738.cos.ap-shanghai.myqcloud.com/MechabellumModManager/${filename}`;
    return download.edition === "cn" && download.url === mirror3 ? mirror3 : null;
  }
  function safeAssetUrl(value) {
    const candidate = text(value, 1200);
    let decoded;
    try {
      decoded = decodeURIComponent(candidate);
    } catch (_) {
      return null;
    }
    if (!/^assets\/[a-zA-Z0-9_./% -]+\.(?:png|jpe?g|webp|svg)$/i.test(candidate)) return null;
    if (!/^assets\/[a-zA-Z0-9_./ -]+\.(?:png|jpe?g|webp|svg)$/i.test(decoded)) return null;
    if (decoded.includes("\\") || decoded.split("/").some((part) => part === ".." || part === ".")) return null;
    return candidate;
  }
  function localizedFields(value, keys) {
    const result = {};
    for (const language of ["zh-CN", "en", "de", "ja", "ru"]) {
      const fields = {};
      for (const key3 of keys) {
        const translated = text(value?.[language]?.[key3]).trim();
        if (translated) fields[key3] = translated;
      }
      if (Object.keys(fields).length) result[language] = fields;
    }
    return result;
  }
  function relations(value) {
    if (!Array.isArray(value)) return [];
    return value.map((item) => ({
      id: text(typeof item === "string" ? item : item?.id).trim(),
      reason: text(item?.reason).trim(),
      locales: localizedFields(item?.locales, ["reason"])
    })).filter((item) => item.id);
  }
  function feedbackChoices(value) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      const label = text(item?.label, 128).trim();
      const address = text(item?.url, 2048).trim();
      if (!label || !/^https:\/\//i.test(address) || /[\s\\]/u.test(address)) return [];
      try {
        const url = new URL(address);
        return url.hostname && !url.username && !url.password ? [{ label, url: address }] : [];
      } catch {
        return [];
      }
    });
  }
  function versionHistory(value) {
    if (!Array.isArray(value)) return [];
    return value.map((item) => ({
      version: text(item?.version, 80),
      updatedAt: text(item?.updatedAt, 80),
      changelog: text(item?.changelog),
      locales: localizedFields(item?.locales, ["changelog"])
    })).filter((item) => item.version && (item.changelog || Object.keys(item.locales).length));
  }
  function conflictsFor(mod, mods) {
    const result = new Map(mod.conflicts.map((link) => [link.id.toLowerCase(), link]));
    for (const other of mods) {
      const reverse = other.conflicts.find((link) => link.id.toLowerCase() === mod.id.toLowerCase());
      if (reverse && !result.has(other.id.toLowerCase())) result.set(other.id.toLowerCase(), { ...reverse, id: other.id });
    }
    return Array.from(result.values());
  }
  function normalizeMod(raw, index = 0) {
    const source = raw && typeof raw === "object" ? raw : {};
    const translations = localizedFields(source.locales, ["name", "summary", "changelog", "preview"]);
    const localized = translations[activeLanguage()] || {};
    const mod = {
      id: text(source.id, 180).trim(),
      name: text(localized.name || source.name, 220).trim() || text(source.id, 180).trim() || h("\u672A\u547D\u540D Mod"),
      author: text(source.author, 180).trim() || h("\u4F5C\u8005\u672A\u6807\u6CE8"),
      version: text(source.version, 80).trim(),
      summary: text(localized.summary || source.summary),
      category: text(source.category, 100).trim() || h("\u672A\u5206\u7C7B"),
      tags: list(source.tags, 20),
      usage: text(source.usage, 300),
      branches: list(source.branches),
      updatedAt: text(source.updatedAt, 80),
      preview: safeAssetUrl(localized.preview) || safeAssetUrl(source.preview),
      changelog: text(localized.changelog || source.changelog),
      versionHistory: versionHistory(source.versionHistory),
      feedback: text(source.feedback, 1500),
      feedbackChoices: feedbackChoices(source.feedbackChoices),
      requires: relations(source.requires),
      conflicts: relations(source.conflicts),
      locales: translations,
      minManagerVersion: text(source.minManagerVersion, 80),
      originalIndex: index
    };
    const tagLabels = global.MMMHomeTags?.[activeLanguage()];
    mod.displayTags = Array.from(new Set(mod.tags.map((tag) => tagLabels?.[tag] ?? tag)));
    mod.searchText = normalizeText([
      mod.id,
      mod.name,
      source.name,
      mod.author,
      mod.summary,
      source.summary,
      mod.category,
      categoryName(mod.category),
      ...mod.tags,
      ...mod.displayTags,
      ...Object.values(mod.locales).flatMap((locale) => [locale.name, locale.summary])
    ].join(" "));
    return mod;
  }
  function filterMods(mods, query = "", category = "", author = "") {
    const terms = normalizeText(query).split(/\s+/u).filter(Boolean);
    return mods.filter((mod) => (!category || mod.category === category) && (!author || mod.author === author) && terms.every((term) => (mod.searchText || normalizeText([
      mod.id,
      mod.name,
      mod.author,
      mod.summary,
      categoryName(mod.category),
      ...mod.tags || []
    ].join(" "))).includes(term)));
  }
  function compareNames(left, right) {
    return String(left).localeCompare(String(right), activeLanguage(), { numeric: true, sensitivity: "base" });
  }
  function sortMods(mods, order = "name") {
    return mods.slice().sort((left, right) => {
      if (order === "recent") {
        const leftDate = Date.parse(left.updatedAt) || 0;
        const rightDate = Date.parse(right.updatedAt) || 0;
        if (leftDate !== rightDate) return rightDate - leftDate;
      }
      if (order === "author") {
        const authorDifference = compareNames(left.author, right.author);
        if (authorDifference) return authorDifference;
      }
      return compareNames(left.name, right.name) || left.originalIndex - right.originalIndex;
    });
  }
  function compareVersions(left, right) {
    const parse2 = (value) => {
      const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(text(value, 80).trim());
      if (!match) return null;
      const parts = match.slice(1).map((part) => Number(part || 0));
      return parts.every(Number.isSafeInteger) ? parts : null;
    };
    const a = parse2(left);
    const b = parse2(right);
    if (!a || !b) return null;
    for (let index = 0; index < 4; index += 1) {
      if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
    }
    return 0;
  }
  function parseHash(value) {
    const hash = text(value, 1e3).replace(/^#/, "");
    if (hash.startsWith("mod=")) {
      try {
        const id = decodeURIComponent(hash.slice(4));
        return id && id.length <= 180 ? { kind: "mod", id } : { kind: "invalid" };
      } catch (_) {
        return { kind: "invalid" };
      }
    }
    if (hash.startsWith("guide-") && GUIDE_TABS.has(hash.slice(6))) {
      return { kind: "guide", tab: hash.slice(6) };
    }
    return { kind: "section", id: hash };
  }
  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return "";
    if (value < 1024) return value + " B";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
    return (value / (1024 * 1024)).toFixed(1) + " MB";
  }
  function formatDate(value) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return "";
    const language = activeLanguage();
    const formatted = new Intl.DateTimeFormat(language, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: "Asia/Shanghai"
    }).format(date);
    return language === "zh-CN" ? formatted.replace(/\//g, ".") : formatted;
  }
  const SUPPORT_KINDS = Object.freeze({ content: "\u5185\u5BB9\u4E3E\u62A5", security: "\u5B89\u5168\u6F0F\u6D1E", appeal: "\u5904\u7F6E\u7533\u8BC9", privacy: "\u4E2A\u4EBA\u4FE1\u606F\u7533\u8BF7" });
  function supportText(template, values = {}) {
    return global.MMMi18n?.t(template, template, values) ?? template.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
  }
  function buildSupportDraft(fields) {
    const source = fields && typeof fields === "object" ? fields : {};
    const kind = Object.hasOwn(SUPPORT_KINDS, source.kind) ? source.kind : "content";
    const clean = (value, limit, multiline = false) => Array.from(text(value, limit * 2).replace(/\r\n?/g, "\n").replace(multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, " ").trim()).slice(0, limit).map((character) => character.length === 1 && /[\uD800-\uDFFF]/.test(character) ? "\uFFFD" : character).join("");
    const title = clean(source.title, 80);
    const locator = clean(source.locator, 240);
    const details = clean(source.details, 2e3, true);
    if (title.length < 4 || details.length < 10) return null;
    const kindLabel = supportText(SUPPORT_KINDS[kind]);
    const subject = supportText("\u94A2\u94C1\u6307\u6325\u5B98\u6A21\u7EC4\u7BA1\u7406\u5DE5\u5177 \xB7 {kind} \xB7 {title}", { kind: kindLabel, title });
    const body = [
      supportText("\u4E8B\u9879\u7C7B\u578B\uFF1A{kind}", { kind: kindLabel }),
      supportText("\u7B80\u8981\u6807\u9898\uFF1A{title}", { title }),
      supportText("\u76F8\u5173\u6A21\u7EC4\u3001\u9875\u9762\u6216\u539F\u5904\u7406\u7F16\u53F7\uFF1A{locator}", { locator: locator || supportText("\u672A\u586B\u5199") }),
      "",
      supportText("\u8BF4\u660E\u4E0E\u5E0C\u671B\u7684\u5904\u7406\uFF1A"),
      details,
      "",
      supportText("\u8BF7\u901A\u8FC7\u672C\u90AE\u4EF6\u56DE\u590D\uFF1B\u5982\u9700\u8865\u5145\u8D44\u6599\uFF0C\u8BF7\u8BF4\u660E\u6838\u67E5\u7528\u9014\u3002")
    ].join("\n");
    const draft = supportText("\u6536\u4EF6\u4EBA\uFF1A{mailbox}", { mailbox: "llxmod@foxmail.com" }) + "\n" + supportText("\u4E3B\u9898\uFF1A{subject}", { subject }) + "\n\n" + body;
    const subjectLink = "mailto:llxmod@foxmail.com?subject=" + encodeURIComponent(subject);
    const fullLink = subjectLink + "&body=" + encodeURIComponent(body);
    const bodyIncluded = fullLink.length <= 1800;
    return { draft, mailto: bodyIncluded ? fullLink : subjectLink, bodyIncluded };
  }
  function initializeSupportForm(document) {
    const form = document.getElementById("support-form");
    if (!form) return false;
    form.noValidate = true;
    const field = (key3) => document.getElementById("support-" + key3);
    const output = field("draft");
    const message = field("message");
    const mail = field("mail");
    let draft = null;
    let generation = 0;
    function markKind() {
      document.querySelectorAll(".support-shortcuts a").forEach((link) => {
        if (link.getAttribute("href") === "#" + field("kind").value) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      });
    }
    function invalidate() {
      generation += 1;
      draft = null;
      output.value = "";
      field("result").hidden = true;
      field("copy").disabled = true;
      mail.removeAttribute("href");
      markKind();
      message.textContent = supportText("\u586B\u5199\u5185\u5BB9\u4EC5\u5728\u672C\u9875\u6682\u5B58\u3002\u6574\u7406\u8349\u7A3F\u540E\uFF0C\u8BF7\u81EA\u884C\u53D1\u9001\u90AE\u4EF6\u3002");
    }
    function pickKind() {
      const requested = global.location.hash.slice(1);
      if (Object.hasOwn(SUPPORT_KINDS, requested)) {
        field("kind").value = requested;
        document.getElementById("report-form").scrollIntoView({ block: "start" });
      }
      markKind();
    }
    pickKind();
    if (field("kind").value === "content") {
      const params = new URLSearchParams(global.location.search);
      const id = params.get("mod") || "";
      const version = params.get("version") || "";
      if (/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(id)) {
        field("locator").value = id + (/^[\w.+-]{1,80}$/.test(version) ? " \xB7 " + version : "");
      }
    }
    global.addEventListener("hashchange", () => {
      pickKind();
      invalidate();
    });
    form.addEventListener("input", invalidate);
    form.addEventListener("change", invalidate);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      draft = buildSupportDraft({ kind: field("kind").value, title: field("title").value, locator: field("locator").value, details: field("details").value });
      if (!draft) {
        message.textContent = supportText("\u8BF7\u586B\u5199\u81F3\u5C11 4 \u4E2A\u5B57\u7684\u6807\u9898\uFF0C\u4EE5\u53CA\u81F3\u5C11 10 \u4E2A\u5B57\u7684\u95EE\u9898\u8BF4\u660E\u3002");
        (field("title").value.trim().length < 4 ? field("title") : field("details")).focus();
        return;
      }
      generation += 1;
      output.value = draft.draft;
      field("result").hidden = false;
      field("copy").disabled = false;
      mail.href = draft.mailto;
      field("mail-note").textContent = supportText(draft.bodyIncluded ? "\u90AE\u4EF6\u5BA2\u6237\u7AEF\u5C06\u9884\u586B\u6536\u4EF6\u4EBA\u3001\u4E3B\u9898\u548C\u6B63\u6587\u3002\u8BF7\u68C0\u67E5\u5185\u5BB9\u3001\u6309\u9700\u6DFB\u52A0\u9644\u4EF6\uFF0C\u518D\u81EA\u884C\u53D1\u9001\u3002" : "\u8349\u7A3F\u8F83\u957F\uFF0C\u90AE\u4EF6\u94FE\u63A5\u53EA\u9884\u586B\u6536\u4EF6\u4EBA\u548C\u4E3B\u9898\u3002\u8BF7\u5148\u590D\u5236\u8349\u7A3F\uFF0C\u7C98\u8D34\u5230\u90AE\u4EF6\u6B63\u6587\u540E\u81EA\u884C\u53D1\u9001\u3002");
      message.textContent = supportText("\u8349\u7A3F\u5DF2\u6574\u7406\uFF0C\u5C1A\u672A\u53D1\u9001\u6216\u53D7\u7406\u3002\u8BF7\u68C0\u67E5\u4E0B\u65B9\u5185\u5BB9\u3002");
      output.focus();
    });
    field("copy").addEventListener("click", async () => {
      if (!draft) return;
      const operation = generation;
      try {
        if (!global.navigator.clipboard || typeof global.navigator.clipboard.writeText !== "function") throw new Error("Clipboard unavailable");
        await global.navigator.clipboard.writeText(draft.draft);
        if (operation === generation) message.textContent = supportText("\u8349\u7A3F\u5DF2\u590D\u5236\uFF0C\u5C1A\u672A\u53D1\u9001\u3002\u8BF7\u7C98\u8D34\u5230\u90AE\u4EF6\u5BA2\u6237\u7AEF\u5E76\u81EA\u884C\u53D1\u9001\u3002");
      } catch (_) {
        if (operation !== generation) return;
        output.focus();
        output.select();
        message.textContent = supportText("\u65E0\u6CD5\u81EA\u52A8\u590D\u5236\uFF0C\u5DF2\u9009\u4E2D\u8349\u7A3F\uFF0C\u8BF7\u6309 Ctrl+C\uFF08Mac \u6309 Command+C\uFF09\u590D\u5236\u3002\u5C1A\u672A\u53D1\u9001\u3002");
      }
    });
    mail.addEventListener("click", () => {
      message.textContent = supportText("\u8BF7\u5728\u81EA\u5DF1\u7684\u90AE\u4EF6\u5BA2\u6237\u7AEF\u786E\u8BA4\u5E76\u53D1\u9001\u3002\u82E5\u672A\u6253\u5F00\u5BA2\u6237\u7AEF\uFF0C\u53EF\u624B\u52A8\u53D1\u9001\u81F3 llxmod@foxmail.com\uFF1B\u672C\u7AD9\u5C1A\u672A\u6536\u5230\u8FD9\u4EFD\u8349\u7A3F\u3002");
    });
    field("clear").addEventListener("click", () => {
      form.reset();
      pickKind();
      invalidate();
      field("title").focus();
    });
    global.addEventListener("pagehide", () => {
      form.reset();
      invalidate();
    });
    field("generate").disabled = false;
    document.documentElement.dataset.websiteReady = "true";
    return true;
  }
  function newerCatalog(feed, previous) {
    if (!feed || feed.format !== "mmm-web-mod-catalog-v1" || !/^[a-f0-9]{64}$/.test(feed.sourceSha256) || !Array.isArray(feed.mods) || feed.mods.length > 1e3 || !Number.isFinite(Date.parse(feed.catalogUpdatedAt))) return false;
    const incoming = Date.parse(feed.catalogUpdatedAt);
    const current = Date.parse(previous.catalogUpdatedAt);
    const removals = (value) => value == null ? 0 : Date.parse(value);
    const removedAt = removals(feed.removalIssuedAt);
    const lastRemovedAt = removals(previous.removalIssuedAt);
    if (!feed.removalIssuedAt || !Number.isFinite(removedAt) || removedAt < lastRemovedAt || incoming < current) return false;
    if (previous.sourceSha256 && incoming === current && removedAt === lastRemovedAt && feed.sourceSha256 !== previous.sourceSha256) return false;
    const ids = /* @__PURE__ */ new Set();
    const validPreview = (path, id) => {
      if (path == null) return true;
      if (typeof path !== "string") return false;
      if (/^assets\/catalog\/[a-f0-9]{64}\.(png|jpg)$/.test(path)) return true;
      const prefix = "assets/mods/" + id + ".";
      return path.startsWith(prefix) && /^(?:(?:en|de|ja|ru|zh-CN)\.)?(?:png|jpg)$/.test(path.slice(prefix.length));
    };
    for (const mod of feed.mods) {
      if (!mod || typeof mod.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(mod.id) || ids.has(mod.id) || typeof mod.version !== "string" || !mod.version || !validPreview(mod.preview, mod.id) || Object.values(mod.locales || {}).some((locale) => !validPreview(locale?.preview, mod.id))) return false;
      ids.add(mod.id);
    }
    return true;
  }
  const helpers = Object.freeze({
    normalizeText,
    categoryName,
    installerUrl,
    safeAssetUrl,
    normalizeMod,
    relations,
    conflictsFor,
    feedbackChoices,
    localizedFields,
    versionHistory,
    filterMods,
    sortMods,
    compareVersions,
    parseHash,
    formatBytes,
    formatDate,
    buildSupportDraft,
    newerCatalog,
    releaseNoteLines
  });
  global.MMM_WEBSITE = helpers;
  if (!global.document) return;
  function initialize() {
    const document = global.document;
    if (initializeSupportForm(document)) return;
    const standard = document.querySelector("[data-author-standard]");
    if (standard) standard.href = "author-standard/2.0.3/" + activeLanguage() + ".md";
    if (activeLanguage() !== "zh-CN") {
      for (const link of document.querySelectorAll("[data-author-mail]")) {
        const update = link.dataset.authorMail === "update";
        const fields = update ? ["\u76EE\u5F55 ID", "\u7248\u672C", "\u66F4\u65B0\u6982\u8FF0", "\u9002\u7528\u5206\u652F\u3001\u4F9D\u8D56\u4E0E\u51B2\u7A81"] : ["\u540D\u79F0", "\u76EE\u5F55 ID", "\u7248\u672C", "\u529F\u80FD\u4E0E\u7528\u6CD5", "\u66F4\u65B0\u6982\u8FF0", "\u9002\u7528\u5206\u652F\u3001\u4F9D\u8D56\u4E0E\u51B2\u7A81", "\u5916\u7F6E\u7D20\u6750\u4E0E\u5B89\u88C5\u4F4D\u7F6E", "\u516C\u5F00\u53CD\u9988\u6E20\u9053"];
        const body = fields.map((field) => h(field) + ": ").join("\r\n");
        const subject = update ? "[Mod\u66F4\u65B0/Update] " : "[Mod\u6295\u7A3F/Submit] ";
        link.href = "mailto:llxmod@foxmail.com?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
      }
    }
    const data = global.MMM_SITE_DATA && typeof global.MMM_SITE_DATA === "object" ? global.MMM_SITE_DATA : {};
    let catalogLoaded = Array.isArray(data.mods);
    const rawMods = catalogLoaded ? data.mods : [];
    let mods = rawMods.map((mod, index) => normalizeMod(mod, index)).filter((mod) => mod.id);
    let byId = new Map(mods.map((mod) => [mod.id, mod]));
    let catalogRevision = data;
    const state = {
      query: "",
      category: "",
      author: "",
      sort: "name",
      visible: PAGE_SIZE,
      previousHash: "#mods",
      dialogOpeners: /* @__PURE__ */ new WeakMap(),
      dialogParents: /* @__PURE__ */ new WeakMap(),
      dialogEpochs: /* @__PURE__ */ new WeakMap(),
      currentModId: null,
      copyOperation: 0,
      toastTimer: null
    };
    const byIdElement = (id) => document.getElementById(id);
    function element(tag, className, content) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (content !== void 0) node.textContent = content;
      return node;
    }
    function svgIcon(kind, className = "icon") {
      const paths = {
        arrow: "M5 12h14m-6-6 6 6-6 6",
        download: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
        copy: "M9 9h11v12H9zM5 15H3V3h11v2",
        cube: "m12 3 9 5-9 5-9-5 9-5Zm-9 5v10l9 5 9-5V8M12 13v10",
        image: "M3 4h18v16H3zM3 16l6-6 6 6 3-3 3 3M15 8h.01",
        close: "m6 6 12 12M18 6 6 18",
        external: "M14 3h7v7M21 3l-11 11M10 3H3v18h18v-7",
        search: "M21 21l-5.2-5.2M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0"
      };
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      if (className) svg.setAttribute("class", className);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", paths[kind] || paths.cube);
      svg.append(path);
      return svg;
    }
    function announce(message) {
      const toast = byIdElement("site-toast");
      if (!toast) return;
      global.clearTimeout(state.toastTimer);
      toast.textContent = message;
      toast.hidden = false;
      toast.classList.add("is-visible");
      state.toastTimer = global.setTimeout(() => {
        toast.classList.remove("is-visible");
        toast.hidden = true;
      }, 4200);
    }
    function openDialog(dialog, opener) {
      if (!dialog || dialog.open) return;
      const focusedOpener = opener || document.activeElement;
      state.dialogOpeners.set(dialog, focusedOpener);
      state.dialogEpochs.set(dialog, (state.dialogEpochs.get(dialog) || 0) + 1);
      const parentDialog = focusedOpener && typeof focusedOpener.closest === "function" ? focusedOpener.closest("dialog[open]") : null;
      if (parentDialog && parentDialog !== dialog) state.dialogParents.set(dialog, parentDialog);
      else state.dialogParents.delete(dialog);
      if (typeof dialog.showModal === "function") dialog.showModal();
      else {
        dialog.setAttribute("open", "");
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
      }
      document.body.classList.add("has-open-dialog");
    }
    function closeDialog(dialog) {
      if (!dialog) return;
      if (typeof dialog.close === "function") dialog.close();
      else {
        dialog.removeAttribute("open");
        finishDialogClose(dialog);
      }
    }
    function finishDialogClose(dialog) {
      if (!document.querySelector("dialog[open]")) document.body.classList.remove("has-open-dialog");
      const opener = state.dialogOpeners.get(dialog);
      const openerDialog = opener && typeof opener.closest === "function" ? opener.closest("dialog") : null;
      if (opener && opener.isConnected && (!openerDialog || openerDialog.open) && typeof opener.focus === "function") opener.focus({ preventScroll: true });
      if (dialog.id === "mod-dialog") state.currentModId = null;
      if (dialog.id === "mod-dialog" && parseHash(global.location.hash).kind === "mod") {
        try {
          global.history.replaceState(null, "", global.location.pathname + global.location.search + state.previousHash);
        } catch (_) {
          global.location.hash = state.previousHash;
        }
      }
    }
    function belongsToDialog(dialog, ancestor) {
      const visited = /* @__PURE__ */ new Set();
      let parent = state.dialogParents.get(dialog);
      while (parent && !visited.has(parent)) {
        if (parent === ancestor) return true;
        visited.add(parent);
        parent = state.dialogParents.get(parent);
      }
      return false;
    }
    function closeChildDialogs(parent) {
      Array.from(document.querySelectorAll("dialog[open]")).reverse().forEach((dialog) => {
        if (belongsToDialog(dialog, parent)) closeDialog(dialog);
      });
    }
    function closeModContext() {
      const dialog = byIdElement("mod-dialog");
      if (!dialog) return;
      closeChildDialogs(dialog);
      if (dialog.open) closeDialog(dialog);
    }
    function fallbackCopy(value, label, opener) {
      let dialog = byIdElement("copy-fallback-dialog");
      if (!dialog) {
        dialog = element("dialog", "site-dialog dialog dialog--compact");
        dialog.id = "copy-fallback-dialog";
        dialog.setAttribute("aria-labelledby", "copy-fallback-title");
        const heading = element("h2", "dialog__title", h("\u624B\u52A8\u590D\u5236"));
        heading.id = "copy-fallback-title";
        const explanation = element("p", "muted", h("\u6D4F\u89C8\u5668\u672A\u5141\u8BB8\u81EA\u52A8\u590D\u5236\u3002\u9009\u4E2D\u4E0B\u9762\u7684\u5185\u5BB9\u540E\uFF0C\u6309 Ctrl+C \u6216\u957F\u6309\u590D\u5236\u3002"));
        const input2 = element("textarea", "copy-fallback-value");
        input2.id = "copy-fallback-value";
        input2.readOnly = true;
        input2.setAttribute("aria-label", h("\u9700\u8981\u590D\u5236\u7684\u5185\u5BB9"));
        const close = element("button", "button button-outline", h("\u5173\u95ED"));
        close.type = "button";
        close.dataset.closeDialog = "";
        dialog.append(heading, explanation, input2, close);
        document.body.append(dialog);
        dialog.addEventListener("close", () => finishDialogClose(dialog));
      }
      byIdElement("copy-fallback-title").textContent = label || h("\u624B\u52A8\u590D\u5236");
      const input = byIdElement("copy-fallback-value");
      input.value = value;
      openDialog(dialog, opener);
      input.focus();
      input.select();
      input.setSelectionRange(0, value.length);
    }
    async function copyText(value, success, label, opener) {
      const operation = ++state.copyOperation;
      const origin = opener || document.activeElement;
      const originDialog = origin && typeof origin.closest === "function" ? origin.closest("dialog") : null;
      const originEpoch = originDialog ? state.dialogEpochs.get(originDialog) : null;
      const modDialog = byIdElement("mod-dialog");
      const originModId = originDialog && (originDialog === modDialog || belongsToDialog(originDialog, modDialog)) ? state.currentModId : null;
      const isCurrent = () => {
        if (operation !== state.copyOperation || !origin || !origin.isConnected) return false;
        if (originDialog && (!originDialog.open || state.dialogEpochs.get(originDialog) !== originEpoch)) return false;
        if (originModId && (!modDialog || !modDialog.open || state.currentModId !== originModId)) return false;
        return true;
      };
      try {
        if (!global.navigator || !global.navigator.clipboard || typeof global.navigator.clipboard.writeText !== "function") throw new Error("clipboard_unavailable");
        await global.navigator.clipboard.writeText(value);
        if (isCurrent()) announce(success || h("\u5DF2\u590D\u5236"));
      } catch (_) {
        if (isCurrent()) fallbackCopy(value, label, origin);
      }
    }
    function createModMedia(mod, className, lazy = true) {
      const media = element("div", className);
      if (!mod.preview) {
        const placeholder = element("div", "mod-card__placeholder");
        placeholder.append(svgIcon("cube"));
        placeholder.append(element("span", "", h("\u4F5C\u8005\u6682\u672A\u63D0\u4F9B\u9884\u89C8\u56FE")));
        media.append(placeholder);
        return media;
      }
      const image = element("img");
      image.src = mod.preview;
      image.alt = h("{name}\u7684\u9884\u89C8\u56FE", { name: mod.name });
      image.loading = lazy ? "lazy" : "eager";
      image.decoding = "async";
      image.width = 640;
      image.height = 360;
      image.addEventListener("error", () => {
        const placeholder = element("div", "mod-card__placeholder");
        placeholder.append(svgIcon("image"), element("span", "", h("\u9884\u89C8\u56FE\u6682\u65F6\u65E0\u6CD5\u663E\u793A")));
        media.replaceChildren(placeholder);
      }, { once: true });
      media.append(image);
      return media;
    }
    function createModCard(mod) {
      const card = element("article", "mod-card");
      const mediaButton = element("button", "mod-card__media");
      mediaButton.type = "button";
      mediaButton.dataset.modId = mod.id;
      mediaButton.setAttribute("aria-label", h("\u67E5\u770B{name}\u7684\u8BE6\u60C5", { name: mod.name }));
      mediaButton.append(createModMedia(mod, "mod-card__image"));
      const body = element("div", "mod-card__body");
      const metadata = element("div", "mod-card__meta");
      metadata.append(element("span", "mod-card__category", categoryName(mod.category)));
      if (mod.version) metadata.append(element("span", "mod-card__version", "v" + mod.version.replace(/^v/, "")));
      const heading = element("h3", "mod-card__title");
      const titleButton = element("button", "text-button", mod.name);
      titleButton.type = "button";
      titleButton.dataset.modId = mod.id;
      heading.append(titleButton);
      body.append(metadata, heading, element("p", "mod-card__author", h("\u4F5C\u8005 {name}", { name: mod.author })));
      body.append(element("p", "mod-card__summary", mod.summary || h("\u4F5C\u8005\u5C1A\u672A\u586B\u5199\u529F\u80FD\u4ECB\u7ECD\u3002")));
      const tags = element("div", "mod-card__tags");
      mod.displayTags.slice(0, 3).forEach((tag) => tags.append(element("span", "tag", tag)));
      if (tags.childElementCount) body.append(tags);
      const footer = element("div", "mod-card__footer");
      footer.append(element("span", "mod-card__date", formatDate(mod.updatedAt) || h("\u65E5\u671F\u672A\u6807\u6CE8")));
      const details = element("button", "mod-card__button", h("\u67E5\u770B\u8BE6\u60C5"));
      details.type = "button";
      details.dataset.modId = mod.id;
      details.append(svgIcon("arrow"));
      footer.append(details);
      body.append(footer);
      card.append(mediaButton, body);
      return card;
    }
    function populateSelect(id, values, label) {
      const select = byIdElement(id);
      if (!select) return;
      const first = element("option", "", label);
      first.value = "";
      select.replaceChildren(first);
      values.forEach((value) => {
        const option = element("option", "", id === "mod-category" ? categoryName(value) : value);
        option.value = value;
        select.append(option);
      });
    }
    function renderMods() {
      const grid = byIdElement("mods-grid");
      if (!grid) return;
      if (!catalogLoaded) {
        grid.replaceChildren();
        const count2 = byIdElement("mods-result-count");
        if (count2) count2.textContent = h("\u6A21\u7EC4\u76EE\u5F55\u672A\u80FD\u8F7D\u5165");
        const empty2 = byIdElement("mods-empty") || element("div", "empty-state");
        empty2.classList.add("catalog-error");
        empty2.hidden = false;
        const actions = element("div", "detail-actions");
        const reload = element("button", "button button-outline", h("\u91CD\u65B0\u52A0\u8F7D\u9875\u9762"));
        reload.type = "button";
        reload.dataset.reloadCatalog = "";
        const source = element("a", "button button-outline", h("\u67E5\u770B GitHub \u6A21\u7EC4\u76EE\u5F55"));
        source.href = "https://github.com/llxlzx/MechabellumMods";
        source.target = "_blank";
        source.rel = "noopener noreferrer";
        actions.append(reload, source);
        empty2.replaceChildren(
          element("h3", "", h("\u76EE\u5F55\u6682\u65F6\u65E0\u6CD5\u663E\u793A")),
          element("p", "", h("\u9875\u9762\u6CA1\u6709\u6210\u529F\u8BFB\u53D6\u6A21\u7EC4\u8D44\u6599\u3002\u4F60\u53EF\u4EE5\u624B\u52A8\u91CD\u65B0\u52A0\u8F7D\uFF0C\u6216\u76F4\u63A5\u67E5\u770B\u6E90\u76EE\u5F55\u3002")),
          actions
        );
        if (!empty2.isConnected) grid.append(empty2);
        const more3 = byIdElement("mods-load-more");
        if (more3) more3.hidden = true;
        const clear2 = byIdElement("mods-clear");
        if (clear2) clear2.hidden = true;
        return;
      }
      const filtered = sortMods(filterMods(mods, state.query, state.category, state.author), state.sort);
      const searchClear = byIdElement("mod-search-clear");
      if (searchClear) searchClear.hidden = !state.query;
      const shown = filtered.slice(0, state.visible);
      grid.replaceChildren(...shown.map(createModCard));
      const count = byIdElement("mods-result-count");
      if (count) count.textContent = h(filtered.length > shown.length ? "\u627E\u5230 {count} \u4E2A\u6A21\u7EC4\uFF0C\u5DF2\u663E\u793A {shown} \u4E2A" : "\u627E\u5230 {count} \u4E2A\u6A21\u7EC4", { count: filtered.length, shown: shown.length });
      const empty = byIdElement("mods-empty");
      if (empty) empty.hidden = filtered.length > 0;
      if (!filtered.length && !empty) {
        const message = element("div", "empty-state");
        message.append(svgIcon("search"), element("h3", "", h("\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684\u6A21\u7EC4")));
        message.append(element("p", "", h("\u8BD5\u8BD5\u5176\u4ED6\u540D\u79F0\u3001\u4F5C\u8005\u6216\u6807\u7B7E\uFF0C\u4E5F\u53EF\u4EE5\u6E05\u9664\u7B5B\u9009\u67E5\u770B\u5168\u90E8\u6A21\u7EC4\u3002")));
        const reset = element("button", "button button-outline", h("\u6E05\u9664\u7B5B\u9009"));
        reset.type = "button";
        reset.dataset.clearMods = "";
        message.append(reset);
        grid.append(message);
      }
      const more2 = byIdElement("mods-load-more");
      if (more2) {
        more2.hidden = state.visible >= filtered.length;
        more2.textContent = h("\u518D\u663E\u793A {count} \u4E2A\u6A21\u7EC4", { count: Math.min(PAGE_SIZE, Math.max(0, filtered.length - shown.length)) });
      }
      const clear = byIdElement("mods-clear");
      if (clear) clear.hidden = !state.query && !state.category && !state.author;
    }
    function clearFilters() {
      state.query = "";
      state.category = "";
      state.author = "";
      state.visible = PAGE_SIZE;
      ["mod-search", "mod-category", "mod-author"].forEach((id) => {
        const control = byIdElement(id);
        if (control) control.value = "";
      });
      renderMods();
      announce(h("\u5DF2\u6E05\u9664\u7B5B\u9009"));
    }
    function definition(label, value) {
      const row = element("div", "detail-meta__row");
      row.append(element("dt", "", label), element("dd", "", value));
      return row;
    }
    function detailSection(title, value, isNote = false) {
      const section = element("section", "detail-section");
      section.append(element("h3", "", title));
      section.append(element("p", isNote ? "detail-empty" : "detail-prose", value));
      return section;
    }
    function openMod(modId, opener) {
      const mod = byId.get(modId);
      if (!mod) {
        closeModContext();
        announce(catalogLoaded ? h("\u6CA1\u6709\u627E\u5230\u8FD9\u4E2A\u6A21\u7EC4\uFF0C\u8BF7\u641C\u7D22\u540D\u79F0\u8BD5\u8BD5\u3002") : h("\u6A21\u7EC4\u76EE\u5F55\u672A\u80FD\u8F7D\u5165\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D\u9875\u9762\u6216\u67E5\u770B\u6E90\u76EE\u5F55\u3002"));
        return;
      }
      const dialog = byIdElement("mod-dialog");
      const body = byIdElement("mod-detail-body");
      if (!dialog || !body) return;
      if (dialog.open && state.currentModId === mod.id) return;
      if (dialog.open) closeChildDialogs(dialog);
      const title = byIdElement("mod-dialog-title");
      if (title) title.textContent = mod.name;
      const layout = element("div", "detail-layout");
      const aside = element("aside", "detail-preview");
      const media = createModMedia(mod, "detail-preview__image", false);
      if (mod.preview) {
        const enlarge = element("button", "detail-preview__button");
        enlarge.type = "button";
        enlarge.dataset.previewImage = mod.preview;
        enlarge.dataset.previewCaption = mod.name;
        enlarge.setAttribute("aria-label", h("\u653E\u5927{name}\u7684\u9884\u89C8\u56FE", { name: mod.name }));
        enlarge.append(media);
        aside.append(enlarge);
      } else aside.append(media);
      const metadata = element("dl", "detail-meta");
      metadata.append(
        definition(h("\u4F5C\u8005"), mod.author),
        definition(h("\u7248\u672C"), mod.version ? "v" + mod.version.replace(/^v/, "") : h("\u76EE\u5F55\u672A\u6807\u6CE8")),
        definition(h("\u5206\u7C7B"), categoryName(mod.category)),
        definition(h("\u66F4\u65B0\u65F6\u95F4"), formatDate(mod.updatedAt) || h("\u76EE\u5F55\u672A\u6807\u6CE8")),
        definition(h("\u7BA1\u7406\u5668\u8981\u6C42"), mod.minManagerVersion ? h("{version} \u53CA\u4EE5\u4E0A", { version: "v" + mod.minManagerVersion.replace(/^v/, "") }) : h("\u76EE\u5F55\u672A\u6807\u6CE8"))
      );
      aside.append(metadata);
      const content = element("div", "detail-content");
      const tags = element("div", "detail-tags");
      mod.displayTags.forEach((tag) => tags.append(element("span", "tag", tag)));
      if (tags.childElementCount) content.append(tags);
      content.append(detailSection(h("\u529F\u80FD\u4E0E\u7528\u6CD5"), mod.summary || h("\u4F5C\u8005\u5C1A\u672A\u586B\u5199\u529F\u80FD\u4E0E\u7528\u6CD5\uFF0C\u4F7F\u7528\u524D\u8BF7\u8054\u7CFB\u4F5C\u8005\u786E\u8BA4\u3002")));
      const compatibility = element("section", "detail-section");
      compatibility.append(element("h3", "", h("\u4F7F\u7528\u4E0E\u517C\u5BB9\u4FE1\u606F")));
      const compatibilityList = element("dl", "detail-meta detail-meta--wide");
      const relationText = (links) => links.map((link) => {
        const name = byId.get(link.id.toLowerCase())?.name || link.id;
        const reason = link.locales[activeLanguage()]?.reason || link.reason;
        return reason ? activeLanguage() === "zh-CN" || activeLanguage() === "ja" ? name + "\uFF08" + reason + "\uFF09" : name + " (" + reason + ")" : name;
      }).join(activeLanguage() === "zh-CN" || activeLanguage() === "ja" ? "\u3001" : ", ") || h("\u672A\u6807\u6CE8");
      compatibilityList.append(
        definition(h("\u7528\u9014"), mod.usage || h("\u672A\u6807\u6CE8")),
        definition(h("\u9002\u7528\u5206\u652F"), mod.branches.length ? mod.branches.map((branch) => branch === "official" ? h("\u6B63\u5F0F\u670D") : branch === "beta" ? h("\u6D4B\u8BD5\u670D") : branch).join(" / ") : h("\u672A\u6807\u6CE8")),
        definition(h("\u4F9D\u8D56"), relationText(mod.requires)),
        definition(h("\u51B2\u7A81"), relationText(conflictsFor(mod, mods)))
      );
      compatibility.append(compatibilityList);
      compatibility.append(element("p", "detail-note", h("\u672A\u6807\u6CE8\u4E0D\u4EE3\u8868\u517C\u5BB9\u6240\u6709\u6E38\u620F\u7248\u672C\u3002\u5B89\u88C5\u524D\u8BF7\u6838\u5BF9\u4F5C\u8005\u8BF4\u660E\u4E0E\u7BA1\u7406\u5668\u4E2D\u7684\u98CE\u9669\u63D0\u793A\u3002")));
      content.append(compatibility);
      const updates = detailSection(h("\u7248\u672C\u66F4\u65B0\u8BF4\u660E"), mod.changelog || h("\u4F5C\u8005\u5C1A\u672A\u586B\u5199\u672C\u6B21\u66F4\u65B0\u8BF4\u660E\u3002"), !mod.changelog);
      for (const entry of mod.versionHistory) {
        const history = element("details", "detail-history");
        history.append(
          element("summary", "", [entry.version, formatDate(entry.updatedAt)].filter(Boolean).join(" \xB7 ")),
          element("p", "detail-prose", entry.locales[activeLanguage()]?.changelog || entry.changelog || h("\u672A\u63D0\u4F9B\u66F4\u65B0\u8BF4\u660E"))
        );
        updates.append(history);
      }
      content.append(updates);
      const feedback = detailSection(h("\u53CD\u9988\u4E0E\u4EA4\u6D41"), mod.feedbackChoices.length ? h("\u9009\u62E9\u4F5C\u8005\u63D0\u4F9B\u7684\u53CD\u9988\u6E20\u9053\u3002") : mod.feedback || h("\u6765\u4FE1\u65F6\u8BF7\u6CE8\u660E Mod ID\u3001\u6E38\u620F\u7248\u672C\u548C\u9047\u5230\u7684\u95EE\u9898\u3002"), !mod.feedbackChoices.length && !mod.feedback);
      if (mod.feedbackChoices.length) {
        const links = element("div", "detail-actions");
        for (const choice of mod.feedbackChoices) {
          const link = element("a", "button button-outline", choice.label === "QQ \u9891\u9053" ? h("QQ \u9891\u9053") : choice.label);
          link.href = choice.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          links.append(link);
        }
        feedback.append(links);
        if (mod.feedback) {
          const original = element("details", "detail-history");
          original.append(element("summary", "", h("\u4F5C\u8005\u7684\u8054\u7CFB\u65B9\u5F0F\u8BF4\u660E\uFF08\u539F\u6587\uFF09")), element("p", "detail-prose", mod.feedback));
          feedback.append(original);
        }
      }
      content.append(feedback);
      const actions = element("div", "detail-actions");
      const copyId = element("button", "button button-primary", h("\u590D\u5236 Mod ID"));
      copyId.type = "button";
      copyId.dataset.copyModId = mod.id;
      copyId.append(svgIcon("copy"));
      const guide = element("a", "button button-outline", h("\u67E5\u770B\u5B89\u88C5\u6B65\u9AA4"));
      guide.href = "#guide-daily";
      guide.dataset.closeModForGuide = "";
      const report = element("a", "button button-outline", h("\u4E3E\u62A5\u6B64\u6A21\u7EC4"));
      const reportQuery = new URLSearchParams({ mod: mod.id, version: mod.version });
      if (activeLanguage() !== "zh-CN") reportQuery.set("lang", activeLanguage());
      report.href = "safety.html?" + reportQuery + "#content";
      actions.append(copyId, guide, report);
      content.append(actions, element("p", "detail-install-hint", h("\u5728\u7BA1\u7406\u5668\u7684\u201CMod \u5DE5\u574A\u201D\u641C\u7D22 {id}\uFF0C\u52A0\u5165\u672C\u5730\u5E93\u540E\uFF0C\u5728\u65B9\u6848\u4E2D\u52FE\u9009\u5E76\u5E94\u7528\u3002", { id: mod.id })));
      layout.append(aside, content);
      body.replaceChildren(layout);
      state.currentModId = mod.id;
      openDialog(dialog, opener);
    }
    function showModFromCard(id, opener) {
      const current = parseHash(global.location.hash);
      if (current.kind !== "mod") state.previousHash = global.location.hash || "#mods";
      openMod(id, opener);
      if (byId.has(id) && (current.kind !== "mod" || current.id !== id)) global.location.hash = "mod=" + encodeURIComponent(id);
    }
    function openPreview(source, caption, opener) {
      const safeSource = safeAssetUrl(source);
      const dialog = byIdElement("preview-dialog");
      const image = byIdElement("preview-image");
      if (!safeSource || !dialog || !image) return;
      image.src = safeSource;
      image.alt = caption || h("\u754C\u9762\u9884\u89C8");
      const description = byIdElement("preview-caption");
      if (description) description.textContent = caption || h("\u754C\u9762\u9884\u89C8");
      openDialog(dialog, opener);
    }
    function renderDownloads() {
      const release = data.release && typeof data.release === "object" ? data.release : {};
      const version = text(release.version, 80);
      const candidate = byIdElement("candidate-release");
      if (candidate) {
        const notesVersion = candidate.dataset.notesVersion;
        candidate.hidden = notesVersion !== data.candidateVersion || compareVersions(notesVersion, version) !== 1;
      }
      document.querySelectorAll("[data-release-version]").forEach((node) => {
        node.textContent = version ? "v" + version.replace(/^v/, "") : h("\u67E5\u770B\u516C\u5F00\u7248\u672C");
      });
      ["public-version", "public-release-version", "release-version"].forEach((id) => {
        const node = byIdElement(id);
        if (node) node.textContent = version ? "v" + version.replace(/^v/, "") : h("\u672A\u786E\u8BA4");
      });
      ["public-release-date", "release-date"].forEach((id) => {
        const node = byIdElement(id);
        if (node) node.textContent = formatDate(release.publishedAt) || h("\u4EE5\u53D1\u5E03\u9875\u4E3A\u51C6");
      });
      const releaseTitle = byIdElement("download-release-title");
      if (releaseTitle) releaseTitle.textContent = h("\u4E0B\u8F7D\u7BA1\u7406\u5668") + (version ? " v" + version.replace(/^v/, "") : "");
      const options = byIdElement("download-options");
      if (options) {
        const available = Array.isArray(release.downloads) ? release.downloads.filter((item) => installerUrl(item, version)) : [];
        const cards = available.map((download) => {
          const card = element("article", "download-option" + (download.edition === "cn" ? " download-option--recommended" : ""));
          const edition = download.edition === "cn" ? h("\u56FD\u5185\u7248") : h("\u56FD\u9645\u7248");
          card.append(element("span", "download-option__label", download.edition === "cn" ? h("\u4E2D\u56FD\u5927\u9646\u73A9\u5BB6") : h("\u5176\u4ED6\u5730\u533A\u73A9\u5BB6")));
          card.append(element("h3", "", edition));
          card.append(element("p", "", download.edition === "cn" ? h("\u4F18\u5148\u4F7F\u7528\u56FD\u5185\u955C\u50CF\u4E0B\u8F7D\uFF0C\u9002\u5408\u4E2D\u56FD\u5927\u9646\u7F51\u7EDC\u3002") : h("\u4F18\u5148\u4F7F\u7528 GitHub \u4E0B\u8F7D\uFF0C\u9002\u5408\u5176\u4ED6\u5730\u533A\u7F51\u7EDC\u3002")));
          const information = ["Windows 10 / 11", h("64 \u4F4D"), formatBytes(download.bytes)].filter(Boolean);
          card.append(element("p", "download-option__meta", information.join(" \xB7 ")));
          const link = element("a", "button " + (download.edition === "cn" ? "button-primary" : "button-outline"), download.edition === "cn" ? h("\u4E0B\u8F7D\u56FD\u5185\u7248\u5B89\u88C5\u5305") : h("\u4E0B\u8F7D\u56FD\u9645\u7248\u5B89\u88C5\u5305"));
          const localDownload = document.documentElement.hasAttribute("data-local-installers") && ["127.0.0.1", "localhost"].includes(location.hostname);
          link.href = localDownload ? "installers/" + new URL(download.url).pathname.split("/").pop() : download.url;
          if (localDownload) link.download = new URL(download.url).pathname.split("/").pop();
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.append(svgIcon("download"));
          card.append(link);
          if (typeof download.sha256 === "string" && /^[a-fA-F0-9]{64}$/.test(download.sha256)) {
            const verification = data.releaseVerification || {};
            const signed = (verification.version === version || !verification.version && version === "2.0.3") && /^[a-f0-9]{64}$/.test(verification.manifest) && /^[a-f0-9]{64}$/.test(verification.verifier);
            const checksum = element("details", "download-checksum");
            checksum.append(element("summary", "", signed ? h("\u6821\u9A8C\u5B89\u88C5\u5305\u4E0E\u53D1\u5E03\u7B7E\u540D") : h("\u6821\u9A8C\u5B89\u88C5\u5305")));
            checksum.append(element("code", "checksum-value", download.sha256.toUpperCase()));
            const copy = element("button", "text-button", h("\u590D\u5236\u6821\u9A8C\u503C"));
            copy.type = "button";
            copy.dataset.copyChecksum = download.sha256.toUpperCase();
            checksum.append(copy);
            if (Number.isSafeInteger(download.bytes) && download.bytes > 0)
              checksum.append(element("p", "detail-note", h("\u6587\u4EF6\u5927\u5C0F\uFF1A{bytes} \u5B57\u8282\u3002", { bytes: download.bytes.toLocaleString(activeLanguage()) })));
            checksum.append(element("p", "detail-note", h("\u6253\u5F00\u5B89\u88C5\u5305\u6240\u5728\u6587\u4EF6\u5939\uFF0C\u5728\u5730\u5740\u680F\u8F93\u5165 powershell \u5E76\u56DE\u8F66\u3002\u8FD0\u884C\u4E0B\u9762\u7684\u547D\u4EE4\uFF0C\u5C06\u7ED3\u679C\u4E0E\u4E0A\u65B9\u6821\u9A8C\u503C\u5BF9\u7167\u3002")));
            const filename = new URL(link.href).pathname.split("/").pop();
            checksum.append(element("code", "checksum-value", "Get-FileHash -Algorithm SHA256 -LiteralPath .\\" + filename));
            if (signed || version === "2.0.2") {
              checksum.append(element("p", "detail-note", h(signed ? "\u9996\u6B21\u5B89\u88C5\u6216\u4ECE 2.0.2 \u5347\u7EA7\u65F6\uFF0C\u53EF\u4EE5\u5148\u6838\u5BF9\u53D1\u5E03\u7B7E\u540D\u3002\u628A\u4EE5\u4E0B\u4E24\u4EFD\u6587\u4EF6\u548C\u5B89\u88C5\u5305\u653E\u5728\u540C\u4E00\u6587\u4EF6\u5939\u3002" : "2.0.2 \u4F7F\u7528 SHA-256 \u6821\u9A8C\u3002\u628A\u7248\u672C\u6E05\u5355\u3001\u6821\u9A8C\u811A\u672C\u548C\u5B89\u88C5\u5305\u653E\u5728\u540C\u4E00\u6587\u4EF6\u5939\u3002")));
              const manifestLink = element("a", "text-button", h(signed ? "\u4E0B\u8F7D\u7B7E\u540D\u6E05\u5355" : "\u4E0B\u8F7D\u7248\u672C\u6E05\u5355"));
              manifestLink.href = "data/release-manifest.json?v=" + (signed ? verification.manifest.slice(0, 16) : "2.0.2");
              manifestLink.download = "latest.json";
              const verifierLink = element("a", "text-button", h("\u4E0B\u8F7D\u6821\u9A8C\u811A\u672C"));
              verifierLink.href = "data/verify-manager-update.txt?v=" + (signed ? verification.verifier.slice(0, 16) : "2.0.2");
              verifierLink.download = "verify_manager_update.ps1";
              const verificationLinks = element("p", "detail-note");
              verificationLinks.append(manifestLink, document.createTextNode(" \xB7 "), verifierLink);
              checksum.append(verificationLinks);
              checksum.append(element("p", "detail-note", h(signed ? "\u5728\u540C\u4E00\u4E2A PowerShell \u7A97\u53E3\u8FD0\u884C\u4EE5\u4E0B\u547D\u4EE4\u3002\u51FA\u73B0 Verified \u548C\u5BF9\u5E94\u7248\u672C\u540E\uFF0C\u518D\u6253\u5F00\u5B89\u88C5\u5305\u3002" : "\u5728 PowerShell \u4E2D\u8FD0\u884C\u4EE5\u4E0B\u547D\u4EE4\uFF0C\u6838\u5BF9\u7248\u672C\u3001\u6587\u4EF6\u5927\u5C0F\u548C SHA-256\u3002")));
              checksum.append(element("code", "checksum-value", ".\\verify_manager_update.ps1 -Manifest .\\latest.json -ExpectedVersion " + version + " -Edition " + download.edition + " -Installer .\\" + filename));
            }
            card.append(checksum);
          }
          return card;
        });
        options.replaceChildren(...cards);
        if (!cards.length) options.append(element("p", "detail-note", h("\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u5B89\u88C5\u5305\u94FE\u63A5\uFF0C\u8BF7\u901A\u8FC7\u9879\u76EE\u516C\u5F00\u53D1\u5E03\u9875\u67E5\u770B\u53EF\u7528\u7248\u672C\u3002")));
      }
      const notesContainer = byIdElement("release-notes-list") || byIdElement("release-notes");
      if (notesContainer) {
        const notes = releaseNoteLines(release);
        const items = notes.length ? notes.map((note) => element("li", "", note)) : [element("li", "muted", h("\u8BE5\u7248\u672C\u7684\u5B8C\u6574\u8BF4\u660E\u8BF7\u4EE5\u516C\u5F00\u53D1\u5E03\u9875\u4E3A\u51C6\u3002"))];
        if (notesContainer.matches("ul, ol")) notesContainer.replaceChildren(...items);
        else {
          const notesList = element("ul", "release-notes-list");
          notesList.append(...items);
          notesContainer.replaceChildren(notesList);
        }
      }
    }
    function selectGuide(tab, updateHash = false) {
      if (!GUIDE_TABS.has(tab)) return;
      document.querySelectorAll("[data-guide-tab]").forEach((button) => {
        const selected = button.dataset.guideTab === tab;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
        button.classList.toggle("is-active", selected);
      });
      document.querySelectorAll("[data-guide-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.guidePanel !== tab;
      });
      if (updateHash) {
        const hash = "#guide-" + tab;
        try {
          global.history.replaceState(null, "", global.location.pathname + global.location.search + hash);
        } catch (_) {
          global.location.hash = hash;
        }
        state.previousHash = hash;
      }
    }
    function applyHash() {
      const parsed = parseHash(global.location.hash);
      if (parsed.kind === "mod") {
        openMod(parsed.id);
        return;
      }
      closeModContext();
      if (parsed.kind === "guide") {
        selectGuide(parsed.tab);
        const guide = byIdElement("guide");
        if (guide) global.requestAnimationFrame(() => guide.scrollIntoView({ block: "start", behavior: "auto" }));
      }
      if (parsed.kind !== "invalid") state.previousHash = global.location.hash || "#mods";
    }
    const mobileToggle = byIdElement("mobile-menu-toggle");
    const navigation = byIdElement("site-nav");
    function closeMobileMenu() {
      if (navigation) navigation.dataset.open = "false";
      if (mobileToggle) mobileToggle.setAttribute("aria-expanded", "false");
    }
    document.addEventListener("click", (event) => {
      const target = event.target instanceof global.Element ? event.target : null;
      if (!target) return;
      const close = target.closest("[data-close-dialog]");
      if (close) {
        closeDialog(close.closest("dialog") || byIdElement(close.dataset.closeDialog));
        return;
      }
      const modTrigger = target.closest("[data-mod-id]");
      if (modTrigger) {
        showModFromCard(modTrigger.dataset.modId, modTrigger);
        return;
      }
      const downloadTrigger = target.closest("[data-open-download]");
      if (downloadTrigger) {
        openDialog(byIdElement("download-dialog"), downloadTrigger);
        closeMobileMenu();
        return;
      }
      if (target.closest("[data-reload-catalog]")) {
        global.location.reload();
        return;
      }
      const copyId = target.closest("[data-copy-mod-id]");
      if (copyId) {
        const mod = byId.get(copyId.dataset.copyModId);
        if (mod) copyText(mod.id, h("\u5DF2\u590D\u5236 {id}\uFF0C\u53EF\u5728\u7BA1\u7406\u5668\u7684 Mod \u5DE5\u574A\u4E2D\u641C\u7D22\u3002", { id: mod.id }), h("\u590D\u5236 Mod ID"), copyId);
        return;
      }
      const checksum = target.closest("[data-copy-checksum]");
      if (checksum) {
        copyText(checksum.dataset.copyChecksum, h("\u5DF2\u590D\u5236 SHA-256 \u6821\u9A8C\u503C"), h("\u590D\u5236 SHA-256"), checksum);
        return;
      }
      const generalCopy = target.closest("[data-copy-text]");
      if (generalCopy) {
        copyText(generalCopy.dataset.copyText, h("\u5DF2\u590D\u5236"), h("\u624B\u52A8\u590D\u5236"), generalCopy);
        return;
      }
      const preview = target.closest("[data-preview-image]");
      if (preview) {
        const image = preview.querySelector("img");
        openPreview(preview.dataset.previewImage || image && image.getAttribute("src"), preview.dataset.previewCaption || image && image.alt, preview);
        return;
      }
      const showcase = target.closest("[data-showcase]");
      if (showcase) {
        const images = {
          workshop: { source: "assets/manager-workshop.png", label: h("Mod \u5DE5\u574A\u79BB\u7EBF\u754C\u9762\u793A\u610F\uFF08\u793A\u4F8B\u6570\u636E\uFF09") },
          library: { source: "assets/manager-library.png", label: h("\u672C\u5730\u5E93\u79BB\u7EBF\u754C\u9762\u793A\u610F\uFF08\u793A\u4F8B\u6570\u636E\uFF09") }
        };
        const selected = images[showcase.dataset.showcase];
        if (selected) {
          const image = byIdElement("hero-screenshot");
          if (image) {
            image.src = selected.source;
            image.alt = selected.label;
            const previewButton = image.closest("[data-preview-image]");
            if (previewButton) {
              previewButton.dataset.previewImage = selected.source;
              previewButton.dataset.previewCaption = selected.label;
            }
          }
          document.querySelectorAll("[data-showcase]").forEach((button) => button.setAttribute("aria-pressed", String(button === showcase)));
        }
        return;
      }
      const guide = target.closest("[data-guide-tab]");
      if (guide) {
        selectGuide(guide.dataset.guideTab, true);
        return;
      }
      if (target.closest("[data-clear-mods]") || target.closest("#mods-clear")) {
        clearFilters();
        return;
      }
      if (target.closest("#mod-search-clear")) {
        state.query = "";
        state.visible = PAGE_SIZE;
        const field = byIdElement("mod-search");
        field.value = "";
        renderMods();
        field.focus();
        return;
      }
      if (target.closest("[data-close-mod-for-guide]")) closeModContext();
      if (navigation && target.closest("#site-nav a")) closeMobileMenu();
      if (mobileToggle && target.closest("#mobile-menu-toggle")) {
        const expanded = mobileToggle.getAttribute("aria-expanded") !== "true";
        mobileToggle.setAttribute("aria-expanded", String(expanded));
        if (navigation) navigation.dataset.open = String(expanded);
      } else if (navigation && navigation.dataset.open === "true" && !navigation.contains(target)) closeMobileMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && navigation && navigation.dataset.open === "true") {
        closeMobileMenu();
        mobileToggle.focus();
      }
      const tab = event.target instanceof global.Element ? event.target.closest("[data-guide-tab]") : null;
      if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const tabs = Array.from(document.querySelectorAll("[data-guide-tab]"));
      const index = tabs.indexOf(tab);
      let nextIndex = index;
      if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = tabs.length - 1;
      else nextIndex = (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      event.preventDefault();
      tabs[nextIndex].focus();
      selectGuide(tabs[nextIndex].dataset.guideTab, true);
    });
    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("close", () => finishDialogClose(dialog));
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rectangle = dialog.getBoundingClientRect();
        if (event.clientX < rectangle.left || event.clientX > rectangle.right || event.clientY < rectangle.top || event.clientY > rectangle.bottom) closeDialog(dialog);
      });
    });
    const search = byIdElement("mod-search");
    if (search) search.addEventListener("input", () => {
      state.query = search.value;
      state.visible = PAGE_SIZE;
      renderMods();
    });
    const searchForm = search && search.closest("form");
    if (searchForm) searchForm.addEventListener("submit", (event) => event.preventDefault());
    ["mod-category", "mod-author", "mod-sort"].forEach((id) => {
      const select = byIdElement(id);
      if (!select) return;
      select.addEventListener("change", () => {
        state[id === "mod-category" ? "category" : id === "mod-author" ? "author" : "sort"] = select.value;
        state.visible = PAGE_SIZE;
        renderMods();
      });
    });
    const more = byIdElement("mods-load-more");
    if (more) more.addEventListener("click", (event) => {
      const grid = byIdElement("mods-grid");
      const previousCount = grid ? grid.querySelectorAll(".mod-card").length : 0;
      state.visible += PAGE_SIZE;
      renderMods();
      if (event.detail === 0 && grid) {
        const firstNewCard = grid.querySelectorAll(".mod-card")[previousCount];
        const focusTarget = firstNewCard && firstNewCard.querySelector(".mod-card__media, .mod-card__title button");
        if (focusTarget) focusTarget.focus();
      }
    });
    const faqSearch = byIdElement("faq-search");
    if (faqSearch) faqSearch.addEventListener("input", () => {
      const query = normalizeText(faqSearch.value);
      const questions = Array.from(document.querySelectorAll(".faq-item"));
      let visible = 0;
      questions.forEach((question) => {
        const match = !query || normalizeText(question.textContent).includes(query);
        question.hidden = !match;
        if (match) visible += 1;
      });
      const empty = byIdElement("faq-empty");
      if (empty) empty.hidden = visible > 0;
      const count = byIdElement("faq-result-count");
      if (count) count.textContent = query ? h("\u627E\u5230 {count} \u4E2A\u76F8\u5173\u95EE\u9898", { count: visible }) : "";
    });
    const backToTop = byIdElement("back-to-top");
    let scrollFramePending = false;
    function updateScrollState() {
      scrollFramePending = false;
      if (backToTop) backToTop.hidden = global.scrollY < 600;
    }
    if (backToTop) backToTop.addEventListener("click", () => {
      const reducedMotion = global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches;
      global.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
      const top = byIdElement("hero-title");
      if (top && typeof top.focus === "function") top.focus({ preventScroll: true });
    });
    global.addEventListener("scroll", () => {
      if (!scrollFramePending) {
        scrollFramePending = true;
        global.requestAnimationFrame(updateScrollState);
      }
    }, { passive: true });
    updateScrollState();
    if (typeof global.IntersectionObserver === "function" && navigation) {
      const sectionLinks = Array.from(navigation.querySelectorAll('a[href^="#"]'));
      const sections = sectionLinks.map((link) => document.getElementById(link.getAttribute("href").slice(1))).filter(Boolean);
      const observer = new global.IntersectionObserver((entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (!visible.length) return;
        const activeId = visible[0].target.id;
        sectionLinks.forEach((link) => {
          const active = link.getAttribute("href") === "#" + activeId;
          link.classList.toggle("is-active", active);
          if (active) link.setAttribute("aria-current", "location");
          else link.removeAttribute("aria-current");
        });
      }, { rootMargin: "-15% 0px -60% 0px", threshold: 0 });
      sections.forEach((section) => observer.observe(section));
    }
    function renderCatalog() {
      populateSelect("mod-category", Array.from(new Set(mods.map((mod) => mod.category))).sort((a, b) => compareNames(categoryName(a), categoryName(b))), h("\u5168\u90E8\u5206\u7C7B"));
      populateSelect("mod-author", Array.from(new Set(mods.map((mod) => mod.author))).sort(compareNames), h("\u5168\u90E8\u4F5C\u8005"));
      for (const field of ["category", "author"]) {
        const select = byIdElement("mod-" + field);
        if (select) {
          select.value = state[field];
          if (select.selectedIndex < 0) select.value = "";
          state[field] = select.value;
        }
      }
      ["mod-search", "mod-category", "mod-author", "mod-sort"].forEach((id) => {
        const control = byIdElement(id);
        if (control) control.disabled = !catalogLoaded;
      });
      const modCount = byIdElement("site-mod-count");
      if (modCount) modCount.textContent = catalogLoaded ? String(mods.length) : "\u2014";
      const authorCount = byIdElement("site-author-count");
      if (authorCount) authorCount.textContent = catalogLoaded ? String(new Set(mods.map((mod) => mod.author)).size) : "\u2014";
      const sourceUpdated = byIdElement("source-updated");
      if (sourceUpdated) sourceUpdated.textContent = formatDate(catalogRevision.catalogUpdatedAt || data.generatedAt) || h("\u4EE5\u9879\u76EE\u4ED3\u5E93\u4E3A\u51C6");
      const heroMods = byIdElement("hero-mod-list");
      if (heroMods) {
        const recommendations = mods.filter((mod) => mod.preview).slice(0, 3).map((mod) => {
          const button = element("button", "hero-mod");
          button.type = "button";
          button.dataset.modId = mod.id;
          const image = element("img");
          image.src = mod.preview;
          image.alt = "";
          image.width = 46;
          image.height = 46;
          image.loading = "lazy";
          const label = element("span", "hero-mod__label");
          label.append(element("strong", "", mod.name), element("small", "", mod.author));
          button.append(image, label, svgIcon("arrow"));
          return button;
        });
        heroMods.replaceChildren(...recommendations);
      }
      renderMods();
    }
    function adoptCatalog(feed) {
      if (!newerCatalog(feed, catalogRevision) || feed.sourceSha256 === catalogRevision.sourceSha256) return false;
      catalogRevision = feed;
      catalogLoaded = true;
      mods = feed.mods.map((mod, index) => normalizeMod(mod, index));
      byId = new Map(mods.map((mod) => [mod.id, mod]));
      renderCatalog();
      if (parseHash(global.location.hash).kind === "mod") {
        state.currentModId = null;
        applyHash();
      }
      return true;
    }
    renderCatalog();
    if (byIdElement("mods-grid") && /^https?:$/.test(global.location.protocol)) {
      const storageKey = "mmm-public-mod-catalog-v1";
      try {
        adoptCatalog(JSON.parse(global.localStorage.getItem(storageKey)));
      } catch (_) {
      }
      (async () => {
        const response = await global.fetch("data/mod-catalog.json", { cache: "no-store", credentials: "omit", mode: "same-origin", redirect: "error", signal: AbortSignal.timeout(4e3) });
        if (!response.ok || !response.body || Number(response.headers.get("content-length")) > 4 * 1024 * 1024) return;
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        for (; ; ) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 4 * 1024 * 1024) {
            await reader.cancel();
            return;
          }
          chunks.push(value);
        }
        const body = await new Blob(chunks).text();
        if (adoptCatalog(JSON.parse(body))) {
          try {
            global.localStorage.setItem(storageKey, body);
          } catch (_) {
          }
        }
      })().catch(() => {
      });
    }
    renderDownloads();
    const activeGuide = document.querySelector('[data-guide-tab][aria-selected="true"]');
    selectGuide(activeGuide ? activeGuide.dataset.guideTab : "install");
    global.addEventListener("hashchange", applyHash);
    applyHash();
    document.documentElement.dataset.websiteReady = "true";
  }
  if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", initialize, { once: true });
  else initialize();
})(typeof window !== "undefined" ? window : globalThis);

// website/tools/manager-release.mjs
var point = Buffer.from("2ZwVLiwynYSntlozVYELjDSq/q5duP9lX4An6AjuNhoEACv5JJE1WxgdE5FVZA85HTuWIZlAdWtU8aBVrfdtlA==", "base64");
var key = createPublicKey({ format: "jwk", key: {
  kty: "EC",
  crv: "P-256",
  x: point.subarray(0, 32).toString("base64url"),
  y: point.subarray(32).toString("base64url")
} });
function websiteRelease(manifest) {
  const message = Buffer.from(manifest.signed?.payload || "", "base64");
  const signature = Buffer.from(manifest.signed?.signature || "", "base64");
  assert.ok(message.length <= 128 * 1024 && signature.length === 64 && verify("sha256", message, { key, dsaEncoding: "ieee-p1363" }, signature), "Invalid manager update signature");
  const release = JSON.parse(message.toString("utf8"));
  assert.equal(release.protocol, "mmm-manager-release-v1");
  assert.equal(manifest.version, release.version);
  assert.match(release.version, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.isFinite(Date.parse(release.publishedAt)), "Missing signed release date");
  assert.equal(manifest.notes, release.notes);
  assert.equal(manifest.publishedAt, release.publishedAt);
  assert.equal(manifest.setupUrlCn, release.installers.cn.url);
  assert.equal(manifest.setupUrlGlobal, release.installers.global.url);
  assert.ok([manifest.setupUrlCn, manifest.setupUrlGlobal].includes(manifest.setupUrl), "Unknown legacy download target");
  const primary = manifest.setupUrl === manifest.setupUrlCn ? release.installers.cn : release.installers.global;
  for (const [field, expected] of Object.entries({
    setupSha256: primary.sha256,
    setupSize: primary.size,
    setupSha256Cn: release.installers.cn.sha256,
    setupSizeCn: release.installers.cn.size,
    setupSha256Global: release.installers.global.sha256,
    setupSizeGlobal: release.installers.global.size,
    build: "v" + release.version,
    installers: release.installers
  })) {
    if (Object.hasOwn(manifest, field)) assert.deepEqual(manifest[field], expected, "Unexpected legacy field: " + field);
  }
  const downloads = ["cn", "global"].map((edition) => {
    const { url, sha256, size } = release.installers[edition];
    assert.equal(globalThis.MMM_WEBSITE.installerUrl({ edition, url }, release.version), url);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 256 * 1024 * 1024, "Invalid installer size");
    return {
      edition,
      label: edition === "cn" ? "\u56FD\u5185\u7248\u5B89\u88C5\u5305" : "\u56FD\u9645\u7248\u5B89\u88C5\u5305",
      url,
      bytes: size,
      sha256,
      filename: new URL(url).pathname.split("/").pop()
    };
  });
  const notes = release.notes.split(/\r?\n/).map((line) => line.replace(/^[•#-]\s*/, "").trim()).filter((line) => line && line !== "v" + release.version && line !== "\u94A2\u94C1\u6307\u6325\u5B98 Mod \u7BA1\u7406\u5668 " + release.version);
  return {
    version: release.version,
    publishedAt: release.publishedAt,
    notes,
    body: release.notes,
    downloads,
    sourceUrl: "https://github.com/llxlzx/MechabellumModManager/releases/tag/v" + release.version
  };
}
function githubManifestAsset(release, github2) {
  assert.ok(!github2.draft && !github2.prerelease && github2.tag_name === "v" + release.version, "GitHub has not published this stable release");
  const attachments = (github2.assets || []).filter((asset2) => asset2.name === "latest.json");
  assert.equal(attachments.length, 1, "Missing or duplicate GitHub latest.json attachment");
  const asset = attachments[0];
  assert.equal(asset.browser_download_url, release.sourceUrl.replace("/tag/", "/download/") + "/latest.json");
  assert.ok(Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 256 * 1024, "Invalid attached manifest size");
  return asset;
}
function checkPublishedAssets(release, github2, mirror3, githubManifestBytes, githubFallback) {
  const asset = githubManifestAsset(release, github2);
  assert.equal(githubManifestBytes?.length, asset.size, "GitHub attached manifest size differs");
  assert.equal(asset.digest, "sha256:" + createHash("sha256").update(githubManifestBytes).digest("hex"), "GitHub attached manifest digest differs");
  const international = JSON.parse(githubManifestBytes.toString("utf8").replace(/^\uFEFF/, ""));
  assert.deepEqual(websiteRelease(international), release, "GitHub and local signed releases disagree");
  assert.equal(international.setupUrl, international.setupUrlGlobal, "GitHub default must select the international edition");
  assert.deepEqual(websiteRelease(githubFallback), release, "GitHub raw fallback and attached release disagree");
  assert.equal(githubFallback.setupUrl, githubFallback.setupUrlGlobal, "GitHub fallback default must select the international edition");
  assert.deepEqual(websiteRelease(mirror3), release, "COS and the local signed release disagree");
  assert.equal(mirror3.setupUrl, mirror3.setupUrlCn, "COS default must select the domestic edition");
  for (const download of release.downloads) {
    const assets = (github2.assets || []).filter((asset2) => asset2.name === download.filename);
    assert.equal(assets.length, 1, "Missing or duplicate GitHub installer: " + download.filename);
    assert.equal(assets[0].browser_download_url, release.sourceUrl.replace("/tag/", "/download/") + "/" + download.filename);
    assert.equal(assets[0].size, download.bytes);
    assert.equal(assets[0].digest, "sha256:" + download.sha256);
  }
}

// website/tools/catalog-view.mjs
import assert2 from "node:assert/strict";
import { createPublicKey as createPublicKey2, verify as verify2 } from "node:crypto";
var point2 = Buffer.from("sBj+xkfDBykYEzgc6uEQyha8ucUq7jLbQC/Y7fd1wqYurDgrn197qriMPYr5O2qo1Iza/63zoyivokhHzFxMgQ==", "base64");
var key2 = createPublicKey2({ format: "jwk", key: {
  kty: "EC",
  crv: "P-256",
  x: point2.subarray(0, 32).toString("base64url"),
  y: point2.subarray(32).toString("base64url")
} });
function readRemovals(blob) {
  if (blob == null) return { issuedAt: null, ids: /* @__PURE__ */ new Set() };
  const canonicalBytes = (encoded, limit) => {
    assert2.ok(typeof encoded === "string" && encoded.length <= Math.ceil(limit / 3) * 4, "Invalid removal encoding");
    const bytes = Buffer.from(encoded, "base64");
    assert2.ok(bytes.length <= limit && bytes.toString("base64") === encoded, "Invalid removal encoding");
    return bytes;
  };
  const payload = canonicalBytes(blob.payload, 1048576);
  const sig = canonicalBytes(blob.signature, 64);
  assert2.ok(sig.length === 64 && verify2("sha256", payload, { key: key2, dsaEncoding: "ieee-p1363" }, sig), "Invalid catalog removal signature");
  const record = JSON.parse(payload.toString("utf8"));
  assert2.ok(Array.isArray(record.removed) && Number.isFinite(Date.parse(record.issuedAt)), "Invalid removal list");
  return { issuedAt: record.issuedAt, ids: new Set(record.removed.map((item) => typeof item?.id === "string" ? item.id.trim().toLowerCase() : "").filter(Boolean)) };
}
function publicCatalog(catalog, previousIssuedAt = null) {
  const removals = readRemovals(catalog.removedSigned);
  if (previousIssuedAt) {
    assert2.ok(removals.issuedAt && Date.parse(removals.issuedAt) >= Date.parse(previousIssuedAt), "Catalog removal list is missing or older than the accepted list");
  }
  const ids = /* @__PURE__ */ new Set();
  const mods = catalog.mods.filter((mod) => {
    assert2.ok(typeof mod?.id === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(mod.id) && !ids.has(mod.id), "Invalid or duplicate Mod ID");
    ids.add(mod.id);
    return !removals.ids.has(mod.id);
  });
  return { mods, removalIssuedAt: removals.issuedAt };
}
function isPublicPreviewPath(modId, path) {
  const legacy = /^mods\/([a-z0-9][a-z0-9._-]*)\/preview(?:\.[a-z]{2,5})?\.png$/.exec(path);
  if (legacy) return legacy[1] === modId;
  const release = /^mods\/([a-z0-9][a-z0-9._-]{0,63})\/releases\/[A-Za-z0-9_-]{16,80}\/preview\.png$/.exec(path);
  return release !== null && release[1] === modId;
}
async function catalogWithPreviews(mod, resolvePreview) {
  const fields = catalogFields(mod);
  const byHash = /* @__PURE__ */ new Map();
  async function assignPreview(metadata, language = "") {
    if (!metadata?.preview) return null;
    assert2.ok(isPublicPreviewPath(mod.id, metadata.preview) && /^[a-f0-9]{64}$/.test(metadata.previewSha256), "Invalid preview for " + mod.id);
    if (!byHash.has(metadata.previewSha256)) {
      byHash.set(metadata.previewSha256, await resolvePreview({ id: mod.id, preview: metadata.preview, previewSha256: metadata.previewSha256 }, language));
    }
    return byHash.get(metadata.previewSha256);
  }
  fields.preview = await assignPreview(mod);
  for (const language of ["zh-CN", "en", "de", "ja", "ru"]) {
    const preview = await assignPreview(mod.locales?.[language], language);
    if (preview) fields.locales[language] = { ...fields.locales[language], preview };
  }
  return fields;
}
function catalogFields(mod) {
  const fields = {};
  for (const key3 of [
    "id",
    "version",
    "name",
    "author",
    "summary",
    "category",
    "usage",
    "updatedAt",
    "changelog",
    "feedback",
    "minManagerVersion",
    "type"
  ]) {
    fields[key3] = typeof mod[key3] === "string" ? mod[key3] : "";
  }
  for (const key3 of ["tags", "branches"]) fields[key3] = Array.isArray(mod[key3]) ? mod[key3].filter((x) => typeof x === "string") : [];
  const helpers = globalThis.MMM_WEBSITE;
  fields.feedbackChoices = helpers.feedbackChoices(mod.feedbackChoices);
  fields.locales = helpers.localizedFields(mod.locales, ["name", "summary", "changelog"]);
  fields.conflicts = helpers.relations(mod.conflicts);
  fields.requires = helpers.relations(mod.requires);
  fields.versionHistory = helpers.versionHistory(mod.versionHistory);
  fields.size = typeof mod.size === "number" ? mod.size : null;
  return fields;
}

// website/tools/release-profile.mjs
import assert3 from "node:assert/strict";
var releaseRoot = "https://github.com/llxlzx/MechabellumModManager/releases";
var cosRoot = "https://mmm-mirror-1312774738.cos.ap-shanghai.myqcloud.com/MechabellumModManager/";
function legacyPublicRelease(github2, mirror3, fallback) {
  assert3.equal(github2.tag_name, "v2.0.2");
  assert3.equal(github2.html_url, releaseRoot + "/tag/v2.0.2");
  assert3.ok(!github2.draft && !github2.prerelease);
  for (const manifest of [mirror3, fallback]) assert3.equal(manifest.version, "2.0.2");
  assert3.equal(mirror3.setupUrl, mirror3.setupUrlCn, "Legacy COS default must point to the China installer");
  assert3.equal(fallback.setupUrl, fallback.setupUrlGlobal, "Legacy GitHub fallback must point to the international installer");
  assert3.equal(mirror3.notes, fallback.notes, "Legacy release notes differ");
  const hashes = {
    cn: "f253b55bdddd37cbba16cd1bf9ef6cc1f338ea81f2b4f85974c1b75fe3d632ef",
    global: "acf91852791e7245aeb4c2e021d4e987fea0ea4f43d42d565aa624fc3d477da4"
  };
  const downloads = Object.entries(hashes).map(([edition, sha256]) => {
    const filename = "MechabellumModManager_Setup_v2.0.2_" + (edition === "cn" ? "CN" : "Global") + ".exe";
    const assets = github2.assets.filter((asset2) => asset2.name === filename);
    assert3.equal(assets.length, 1);
    const [asset] = assets;
    assert3.equal(asset.digest, "sha256:" + sha256);
    assert3.equal(asset.size, edition === "cn" ? 7293972 : 7293984, "Unexpected size of the pinned 2.0.2 installer");
    const upstream = releaseRoot + "/download/v2.0.2/" + filename;
    assert3.equal(asset.browser_download_url, upstream);
    const key3 = edition === "cn" ? "setupUrlCn" : "setupUrlGlobal";
    const url = edition === "cn" ? cosRoot + filename : upstream;
    assert3.equal(mirror3[key3], url);
    assert3.equal(fallback[key3], upstream);
    return { edition, label: edition === "cn" ? "\u56FD\u5185\u7248\u5B89\u88C5\u5305" : "\u56FD\u9645\u7248\u5B89\u88C5\u5305", url, bytes: asset.size, sha256, filename };
  });
  return {
    version: "2.0.2",
    publishedAt: github2.published_at,
    notes: mirror3.notes.split(/\r?\n/).filter((line) => line.startsWith("- ")).map((line) => line.slice(2)),
    downloads,
    sourceUrl: github2.html_url
  };
}

// website/tools/check-release-snapshot.mjs
var root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
var mirror = "https://mmm-mirror-1312774738.cos.ap-shanghai.myqcloud.com";
var releases = "https://github.com/llxlzx/MechabellumModManager/releases";
function readSnapshot(text) {
  const match = /^\s*(?:\/\/[^\n]*\n)?\s*window\.MMM_SITE_DATA\s*=\s*([\s\S]+);\s*$/.exec(text);
  assert4.ok(match, "Invalid public catalog snapshot");
  return JSON.parse(match[1]);
}
async function acceptedWebsiteCatalog(dir, snapshot) {
  let raw;
  try {
    raw = await readFile(resolve(dir, "data/mod-catalog.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return snapshot;
    throw error;
  }
  const feed = JSON.parse(raw);
  assert4.ok(globalThis.MMM_WEBSITE.newerCatalog(feed, snapshot), "Invalid website Mod catalog revision");
  return feed;
}
function compareCatalog(source, published, current) {
  const byId = (rows) => {
    const entries = rows.map((mod) => {
      assert4.ok(typeof mod.id === "string" && mod.id && typeof mod.version === "string", source + ": invalid Mod");
      return [mod.id, catalogFields(mod)];
    });
    const result = Object.fromEntries(entries);
    assert4.equal(entries.length, Object.keys(result).length, source + ": duplicate Mod");
    return result;
  };
  const visible = publicCatalog(current, published.removalIssuedAt);
  assert4.equal(published.removalIssuedAt ?? null, visible.removalIssuedAt, source + ": takedown revision differs");
  assert4.deepEqual(byId(published.mods), byId(visible.mods), source + ": published Mod information differs");
  assert4.equal(published.catalogUpdatedAt, current.updatedAt, source + ": different catalog timestamp");
}
async function main() {
  if (!/^website-(?:online-preview|accounts)-[a-z0-9-]+$/.test(process.argv[2] || "")) throw new Error("Pass the prepared build name");
  const dir = resolve(root, "../dist", process.argv[2]);
  const snapshot = readSnapshot(await readFile(resolve(dir, "data/site-data.js"), "utf8"));
  const catalog = await acceptedWebsiteCatalog(dir, snapshot);
  const asJson = async (url) => JSON.parse((await fetchBytes(url, 2 * 1024 * 1024)).toString("utf8").replace(/^\uFEFF/, ""));
  const [gitCatalog, cosCatalog, latest, github2, githubFallback, project] = await Promise.all([
    asJson("https://raw.githubusercontent.com/llxlzx/MechabellumMods/master/catalog.json"),
    asJson(mirror + "/MechabellumMods/catalog.json"),
    asJson(mirror + "/MechabellumModManager/latest.json"),
    asJson("https://api.github.com/repos/llxlzx/MechabellumModManager/releases/latest"),
    asJson("https://raw.githubusercontent.com/llxlzx/MechabellumModManager/master/release/latest.json"),
    readFile(resolve(root, "../src/MechabellumModManager/MechabellumModManager.csproj"), "utf8")
  ]);
  compareCatalog("GitHub", catalog, gitCatalog);
  compareCatalog("COS", catalog, cosCatalog);
  assert4.deepEqual(gitCatalog, cosCatalog, "GitHub and COS catalog records differ");
  assert4.equal(github2.html_url, releases + "/tag/v" + snapshot.release.version, "GitHub release differs");
  if (github2.tag_name === "v2.0.2") {
    assert4.deepEqual(snapshot.release, legacyPublicRelease(github2, latest, githubFallback));
    assert4.equal(snapshot.releaseVerification, void 0, "2.0.2 predates signed updates");
  } else {
    const signed = JSON.parse(await readFile(resolve(dir, "data/release-manifest.json"), "utf8"));
    const release = websiteRelease(signed);
    assert4.deepEqual(snapshot.release, release, "Website and signed release differ");
    const attachment = githubManifestAsset(release, github2);
    checkPublishedAssets(release, github2, latest, await fetchBytes(attachment.browser_download_url, 256 * 1024, fetch, true), githubFallback);
  }
  assert4.equal(snapshot.counts.mods, snapshot.mods.length);
  const candidate = project.match(/<Version>(\d+\.\d+\.\d+)<\/Version>/)?.[1];
  assert4.ok(candidate, "Manager project does not identify a candidate version");
  assert4.equal(snapshot.candidateVersion, candidate, "Local candidate differs");
  console.log(JSON.stringify({
    mods: catalog.mods.length,
    catalogUpdatedAt: catalog.catalogUpdatedAt,
    publicVersion: latest.version,
    candidateVersion: snapshot.candidateVersion,
    build: process.argv[2]
  }));
}
if (process.argv[1] && basename(process.argv[1]) === "check-release-snapshot.mjs" && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

// website/tools/sync-mod-catalog.mjs
var import_catalog_signature = __toESM(require_catalog_signature(), 1);
var github = "https://raw.githubusercontent.com/llxlzx/MechabellumMods/master/";
var mirror2 = "https://mmm-mirror-1312774738.cos.ap-shanghai.myqcloud.com/MechabellumMods/";
var digest = (bytes) => createHash2("sha256").update(bytes).digest("hex");
var parse = (bytes) => JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
var pointer = "data/mod-catalog.json";
async function readIfExists(path) {
  try {
    const status = await lstat(path);
    if (!status.isFile() || status.isSymbolicLink()) throw new Error("Expected a regular file: " + path);
    return await readFile2(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}
async function ensureDirectory(path) {
  await mkdir(path, { recursive: true });
  const status = await lstat(path);
  assert5.ok(status.isDirectory() && !status.isSymbolicLink(), "Expected a regular directory: " + path);
}
function imageExtension(bytes) {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "jpg";
  throw new Error("Unknown catalog preview format");
}
async function syncModCatalog(site, { readPublic = fetchBytes, expectedDigest = null, requireSignature = false } = {}) {
  site = resolve2(site);
  for (const folder of [site, join(site, "data"), join(site, "assets")]) {
    const entry = await lstat(folder);
    assert5.ok(entry.isDirectory() && !entry.isSymbolicLink(), "Expected a built website directory");
  }
  const snapshot = readSnapshot((await readIfExists(join(site, "data/site-data.js"))).toString("utf8"));
  const [gitBytes, cosBytes] = await Promise.all([github, mirror2].map((base) => readPublic(base + "catalog.json", import_catalog_signature.MAX_CATALOG_BYTES)));
  assert5.ok(gitBytes.equals(cosBytes), "GitHub and COS catalog bytes disagree");
  const parsed = parse(gitBytes);
  const raw = requireSignature || Object.hasOwn(parsed, "catalogSigned") ? (0, import_catalog_signature.verifyCatalog)(gitBytes) : parsed;
  assert5.ok(Array.isArray(raw.mods) && raw.mods.length <= 1e3 && Number.isFinite(Date.parse(raw.updatedAt)) && raw.removedSigned, "Invalid catalog or missing signed takedowns");
  const sourceSha256 = digest(gitBytes);
  if (expectedDigest !== null) assert5.equal(sourceSha256, expectedDigest, "Waiting for the specified publication receipt");
  const guard = join(site, "data/.mod-catalog-sync.lock");
  const lock = await open(guard, "wx");
  try {
    const currentBytes = await readIfExists(join(site, pointer));
    const prior = currentBytes ? parse(currentBytes) : snapshot;
    if (currentBytes) assert5.ok(globalThis.MMM_WEBSITE.newerCatalog(prior, {}), "Invalid existing catalog pointer");
    const floor = [snapshot.removalIssuedAt, prior.removalIssuedAt].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    const visible = publicCatalog(raw, floor);
    const feed = { format: "mmm-web-mod-catalog-v1", catalogUpdatedAt: raw.updatedAt, removalIssuedAt: visible.removalIssuedAt, sourceSha256, mods: [] };
    assert5.ok(globalThis.MMM_WEBSITE.newerCatalog(feed, snapshot) && globalThis.MMM_WEBSITE.newerCatalog(feed, prior), "Stale or conflicting catalog revision");
    const assetFolder = join(site, "assets/catalog");
    await ensureDirectory(assetFolder);
    const transfer = /* @__PURE__ */ new Set();
    async function includePreview(mod, language) {
      let preview = null;
      for (const ext of ["png", "jpg"]) {
        const path = "assets/catalog/" + mod.previewSha256 + "." + ext;
        const cached = await readIfExists(join(site, path));
        if (cached && digest(cached) === mod.previewSha256 && imageExtension(cached) === ext) {
          preview = path;
          break;
        }
      }
      if (!preview) {
        let content = null;
        for (const ext of ["png", "jpg"]) {
          const stem = mod.id + (language ? "." + language : "");
          const cached = await readIfExists(join(site, "assets/mods", stem + "." + ext));
          if (cached && digest(cached) === mod.previewSha256) {
            content = cached;
            break;
          }
        }
        if (!content) {
          for (const base of [mirror2, github]) {
            try {
              const remote = await readPublic(base + mod.preview, 12 * 1024 * 1024);
              if (digest(remote) === mod.previewSha256) {
                content = remote;
                break;
              }
            } catch {
            }
          }
        }
        assert5.ok(content, "No matching preview for " + mod.id);
        preview = "assets/catalog/" + mod.previewSha256 + "." + imageExtension(content);
        await atomicWrite(join(site, preview), content);
      }
      transfer.add(preview);
      return preview;
    }
    for (const mod of visible.mods) {
      feed.mods.push({ ...await catalogWithPreviews(mod, includePreview), sourceUrl: "https://github.com/llxlzx/MechabellumMods/tree/master/mods/" + mod.id });
    }
    const bytes = Buffer.from(JSON.stringify(feed) + "\n");
    assert5.ok(bytes.length <= 4 * 1024 * 1024 && globalThis.MMM_WEBSITE.newerCatalog(feed, prior), "Invalid projected website catalog");
    const changed = !currentBytes?.equals(bytes);
    if (changed) await atomicWrite(join(site, pointer), bytes);
    return { changed, sourceSha256, catalogUpdatedAt: feed.catalogUpdatedAt, mods: feed.mods.length, files: [...transfer, pointer] };
  } finally {
    await lock.close();
    await unlink(guard);
  }
}
async function atomicWrite(path, bytes) {
  const temporary = join(dirname2(path), "." + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
if (process.argv[1] && basename2(process.argv[1]) === "sync-mod-catalog.mjs" && resolve2(process.argv[1]) === fileURLToPath2(import.meta.url)) {
  const [site, expectedDigest, ...extra] = process.argv.slice(2);
  if (!site || extra.length || expectedDigest && !/^[a-f0-9]{64}$/.test(expectedDigest))
    throw new Error("Usage: node tools/sync-mod-catalog.mjs <built-website-directory> [published-catalog-sha256]");
  console.log(JSON.stringify(await syncModCatalog(site, { expectedDigest: expectedDigest || null })));
}

// website/tools/cos-catalog-upload.mjs
import assert6 from "node:assert/strict";
import { createHash as createHash3, createHmac } from "node:crypto";
var pointer2 = "data/mod-catalog.json";
function scheduledUpload(environment, { jobId, leaseToken, attempt }, fetchRequest = fetch) {
  const runner = "https://mechamods.cn/mmm-catalog-runner";
  const token = environment.PUBLISH_RUNNER_TOKEN;
  assert6.equal(environment.AUTHOR_PUBLISH_API_BASE_URL?.replace(/\/$/, ""), runner, "Unexpected site publisher runner");
  assert6.ok(token && token.length <= 256 && !/[\r\n]/.test(token), "Missing publisher authorization");
  assert6.ok(typeof jobId === "string" && /^[a-zA-Z0-9_-]{16,80}$/.test(jobId) && typeof leaseToken === "string" && leaseToken.length > 0 && leaseToken.length <= 256 && Number.isSafeInteger(attempt) && attempt > 0, "Missing active publisher lease");
  const lease = JSON.stringify({ leaseToken, attempt });
  let session;
  return async (path, bytes) => {
    const image = /^assets\/catalog\/[a-f0-9]{64}\.(jpg|png)$/.exec(path);
    assert6.ok(path === pointer2 || image, "Unexpected site publisher path");
    if (!session || session.expiresAt <= Date.now() / 1e3 + 35) {
      const response = await fetchRequest(runner + "/v1/publish/jobs/" + jobId + "/site-credentials", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15e3),
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: lease
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Website credentials unavailable");
      }
      session = await response.json();
      assert6.ok(
        session.jobId === jobId && session.attempt === attempt && /^52df-static-[a-z0-9-]+-1312774738$/.test(session.bucket) && session.region === "ap-shanghai" && Number.isSafeInteger(session.expiresAt) && session.expiresAt > Date.now() / 1e3 + 30 && [session.credentials?.tmpSecretId, session.credentials?.tmpSecretKey, session.credentials?.sessionToken].every((value) => typeof value === "string" && value.length > 0 && !/[\r\n]/.test(value)),
        "Invalid website credential session"
      );
    }
    const { tmpSecretId, tmpSecretKey, sessionToken } = session.credentials;
    const host = session.bucket + ".cos.ap-shanghai.myqcloud.com";
    const key3 = "/mechamods-preview/" + path;
    const now = Math.floor(Date.now() / 1e3);
    const window2 = now - 30 + ";" + Math.min(now + 120, session.expiresAt);
    const hmac = (key4, msg) => createHmac("sha1", key4).update(msg).digest("hex");
    const encodedToken = encodeURIComponent(sessionToken).replace(/[!'()*]/g, (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase());
    const headers = "host=" + host + "&x-cos-security-token=" + encodedToken;
    const canonical = createHash3("sha1").update("put\n" + key3 + "\n\n" + headers + "\n").digest("hex");
    const signature = hmac(hmac(tmpSecretKey, window2), "sha1\n" + window2 + "\n" + canonical + "\n");
    const authorization = "q-sign-algorithm=sha1&q-ak=" + tmpSecretId + "&q-sign-time=" + window2 + "&q-key-time=" + window2 + "&q-header-list=host;x-cos-security-token&q-url-param-list=&q-signature=" + signature;
    const contentType = image ? image[1] === "jpg" ? "image/jpeg" : "image/png" : "application/json; charset=utf-8";
    const result = await fetchRequest("https://" + host + key3, {
      method: "PUT",
      redirect: "error",
      signal: AbortSignal.timeout(3e4),
      body: bytes,
      headers: {
        authorization,
        "x-cos-security-token": sessionToken,
        "content-type": contentType,
        "content-md5": createHash3("md5").update(bytes).digest("base64")
      }
    });
    await result.body?.cancel();
    if (!result.ok) throw new Error("Website hosting write failed");
  };
}

// website/tools/publish-mod-catalog.mjs
var pointer3 = "data/mod-catalog.json";
var bundled = "data/site-data.js";
var sha = (bytes) => createHash4("sha256").update(bytes).digest("hex");
var execute = promisify(execFile);
async function readHosted(path) {
  const url = "https://mechamods.cn/" + path + "?revision=" + randomUUID2();
  try {
    return await fetchBytes(url, path === pointer3 || path === bundled ? 4 * 1024 * 1024 : 12 * 1024 * 1024, async (target, options) => {
      const response = await fetch(target, options);
      if (response.status !== 404) return response;
      await response.body?.cancel();
      throw Object.assign(new Error("Catalog file has not been published"), { code: "NOT_FOUND" });
    });
  } catch (error) {
    if (error.code === "NOT_FOUND") return null;
    throw error;
  }
}
async function upload(path, bytes) {
  const scratch = await mkdtemp(join2(tmpdir(), "mmm-mod-catalog-upload-"));
  const local = join2(scratch, path.split("/").pop());
  const remote = "/mechamods-preview/" + path;
  const environment = "cool-amphibian-d3gig000ffc85751a";
  try {
    await writeFile2(local, bytes);
    if (process.platform === "win32") {
      const command = '$ErrorActionPreference = "Stop"; & tcb.cmd hosting deploy $env:MMM_CATALOG_FILE $env:MMM_CATALOG_REMOTE -e $env:MMM_CATALOG_ENV; exit $LASTEXITCODE';
      await execute(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { windowsHide: true, env: { ...process.env, MMM_CATALOG_FILE: local, MMM_CATALOG_REMOTE: remote, MMM_CATALOG_ENV: environment } }
      );
    } else {
      await execute("tcb", ["hosting", "deploy", local, remote, "-e", environment]);
    }
  } catch {
    throw new Error("Hosting upload failed for " + path);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
async function publishCatalogFiles(site, plan, { get = readHosted, put = upload } = {}) {
  const pointerBytes = await readFile3(join2(site, pointer3));
  const candidate = JSON.parse(pointerBytes.toString("utf8"));
  assert7.equal(candidate.sourceSha256, plan.sourceSha256, "Staged catalog changed");
  assert7.equal(plan.files.at(-1), pointer3);
  const current = await get(pointer3);
  if (current && !current.equals(pointerBytes)) {
    const revision = JSON.parse(current.toString("utf8"));
    assert7.ok(globalThis.MMM_WEBSITE.newerCatalog(revision, {}) && globalThis.MMM_WEBSITE.newerCatalog(candidate, revision), "Hosted revision is invalid, newer or conflicts with the candidate");
  }
  const uploaded = [];
  for (const path of plan.files.slice(0, -1)) {
    const match = /^assets\/catalog\/([a-f0-9]{64})\.(png|jpg)$/.exec(path);
    assert7.ok(match, "Unexpected hosting upload path");
    const bytes = await readFile3(join2(site, path));
    assert7.equal(sha(bytes), match[1], "Staged image mismatch");
    if ((await get(path))?.equals(bytes)) continue;
    await put(path, bytes);
    assert7.ok((await get(path))?.equals(bytes), "Hosted image read-back differs; keep previous catalog");
    uploaded.push(path);
  }
  const beforeCommit = await get(pointer3);
  if (beforeCommit?.equals(pointerBytes)) return { changed: uploaded.length > 0, uploaded };
  assert7.ok(current === null ? beforeCommit === null : current.equals(beforeCommit ?? Buffer.alloc(0)), "Hosted pointer changed during synchronization");
  await put(pointer3, pointerBytes);
  assert7.ok((await get(pointer3))?.equals(pointerBytes), "Publication is unconfirmed; recheck before announcing");
  uploaded.push(pointer3);
  return { changed: true, uploaded };
}
async function syncPublishedCatalog(receipt, { get = readHosted, put, readPublic, requireSignature = false } = {}) {
  assert7.match(receipt, /^[a-f0-9]{64}$/);
  const stage = await mkdtemp(join2(tmpdir(), "mmm-published-catalog-"));
  try {
    await Promise.all(["data", "assets"].map((directory) => mkdir2(join2(stage, directory))));
    const [snapshot, current] = await Promise.all([get(bundled), get(pointer3)]);
    assert7.ok(snapshot, "Website catalog baseline unavailable");
    await writeFile2(join2(stage, bundled), snapshot);
    if (current) await writeFile2(join2(stage, pointer3), current);
    const plan = await syncModCatalog(stage, { expectedDigest: receipt, readPublic, requireSignature });
    const result = await publishCatalogFiles(stage, plan, { get, put });
    return { sourceSha256: plan.sourceSha256, mods: plan.mods, changed: result.changed };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve3(process.argv[1]) === fileURLToPath3(import.meta.url)) {
  const [mode, destination, receipt, ...other] = process.argv.slice(2);
  if (mode === "--scheduled" && destination && !receipt) {
    try {
      const lease = JSON.parse(readFileSync(0, "utf8"));
      const requireSignature = process.env.AUTHOR_REQUIRE_CATALOG_SIGNATURE === "1";
      console.log(JSON.stringify(await syncPublishedCatalog(destination, { put: scheduledUpload(process.env, lease), requireSignature })));
    } catch {
      console.error("Website catalog synchronization could not be confirmed");
      process.exitCode = 1;
    }
  } else {
    if (mode !== "--publish" || !destination || other.length || receipt && !/^[a-f0-9]{64}$/.test(receipt))
      throw new Error("Usage: --publish <built-website-directory> [published-catalog-sha256] or --scheduled <published-catalog-sha256>");
    const site = resolve3(destination);
    const guard = join2(site, "data/.catalog-hosting.lock");
    const lock = await open2(guard, "wx");
    try {
      const plan = await syncModCatalog(site, { expectedDigest: receipt || null });
      console.log(JSON.stringify(await publishCatalogFiles(site, plan)));
    } finally {
      await lock.close();
      await unlink2(guard);
    }
  }
}
export {
  publishCatalogFiles,
  syncPublishedCatalog
};
