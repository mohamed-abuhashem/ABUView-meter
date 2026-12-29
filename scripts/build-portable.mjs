import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { build as esbuild } from "esbuild";

const ROOT = process.cwd();
const NODE_VERSION = "22.14.0";
const NODE_ARCHIVE_NAME = `node-v${NODE_VERSION}-win-x64`;
const NODE_ZIP_URL = `https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ARCHIVE_NAME}.zip`;
const NODE_ZIP_CACHE = `/tmp/${NODE_ARCHIVE_NAME}.zip`;
const NODE_EXTRACT_DIR = `/tmp/${NODE_ARCHIVE_NAME}-extract`;
const PROD_DEPS_DIR = "/tmp/abuview-prod-deps";

const RELEASE_ROOT = path.join(ROOT, "release");
const RELEASE_DIR = path.join(RELEASE_ROOT, "ABUView-Portable");
const ZIP_OUTPUT = path.join(ROOT, "ABUView-Portable.zip");

function log(msg) {
  console.log(`[portable] ${msg}`);
}

function toCRLF(text) {
  return text.replace(/\r?\n/g, "\r\n");
}

function assertAscii(text, label) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) {
      throw new Error(`${label} contains non-ASCII character at index ${i} (char code ${text.charCodeAt(i)}).`);
    }
  }
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    } else if (entry.isSymbolicLink()) {
      const target = fs.realpathSync(srcPath);
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        copyDirRecursive(target, dstPath);
      } else {
        fs.copyFileSync(target, dstPath);
      }
    }
  }
}

function writeTextCRLF(srcPath, dstPath, { requireAscii = false } = {}) {
  const raw = fs.readFileSync(srcPath, "utf-8");
  if (requireAscii) {
    assertAscii(raw, path.basename(srcPath));
  }
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  fs.writeFileSync(dstPath, toCRLF(raw), "utf-8");
}

function getDirStats(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = getDirStats(full);
      bytes += sub.bytes;
      files += sub.files;
    } else if (entry.isFile()) {
      bytes += fs.statSync(full).size;
      files += 1;
    }
  }
  return { bytes, files };
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function verifyZipHeader(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const st = fs.statSync(filePath);
  if (st.size < 10 * 1024 * 1024) return false;
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(2);
  fs.readSync(fd, buf, 0, 2, 0);
  fs.closeSync(fd);
  return buf[0] === 0x50 && buf[1] === 0x4b; // "PK"
}

function verifyPeHeader(filePath) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(2);
  fs.readSync(fd, buf, 0, 2, 0);
  fs.closeSync(fd);
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error(`Bundled ${filePath} is not a valid Windows PE executable (missing MZ header).`);
  }
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8"));
  const appVersion = pkg.version || "1.10.0";
  const expressVersion = (pkg.dependencies && pkg.dependencies.express) || "4.21.2";

  // 1. Normalize root .bat files to CRLF pure ASCII
  for (const bat of ["Start-ABUView.bat", "Stop-ABUView.bat"]) {
    const batPath = path.join(ROOT, bat);
    writeTextCRLF(batPath, batPath, { requireAscii: true });
  }

  // 2. Clean release folder
  log(`Preparing ${RELEASE_DIR} ...`);
  fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  // 3. Build production frontend
  log("Building production frontend (vite build)...");
  fs.rmSync(path.join(ROOT, "dist"), { recursive: true, force: true });
  execFileSync("npm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
  const distSrc = path.join(ROOT, "dist");
  if (!fs.existsSync(path.join(distSrc, "index.html"))) {
    throw new Error("Frontend build did not produce dist/index.html.");
  }
  copyDirRecursive(distSrc, path.join(RELEASE_DIR, "dist"));
  fs.rmSync(path.join(RELEASE_DIR, "dist", "assets", "aistudio"), { recursive: true, force: true });

  // 4. Bundle backend into standalone ESM server.mjs (express kept external)
  log("Bundling backend server -> server.mjs ...");
  const serverOut = path.join(RELEASE_DIR, "server.mjs");
  await esbuild({
    entryPoints: [path.join(ROOT, "server.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    packages: "external",
    outfile: serverOut,
    sourcemap: false,
    logLevel: "warning",
  });

  const bundledCode = fs.readFileSync(serverOut, "utf-8");
  const staticImports = [...bundledCode.matchAll(/^\s*import\s+.*?\s+from\s+["']([^"']+)["']/gm)].map(
    (m) => m[1]
  );
  const externalImports = staticImports.filter(
    (spec) => !spec.startsWith("node:") && !["fs", "os", "path", "net", "crypto", "child_process"].includes(spec)
  );
  log(`Static external imports in server.mjs: ${externalImports.join(", ") || "(none)"}`);
  const unexpectedImports = externalImports.filter((s) => s !== "express");
  if (unexpectedImports.length > 0) {
    throw new Error(`Unexpected runtime imports in server.mjs: ${unexpectedImports.join(", ")}`);
  }

  // 5. Download & extract official Windows x64 Node.js runtime
  if (!verifyZipHeader(NODE_ZIP_CACHE)) {
    log(`Downloading Node.js v${NODE_VERSION} Windows x64 runtime...`);
    fs.rmSync(NODE_ZIP_CACHE, { force: true });
    execFileSync("curl", ["-fsSL", "-o", NODE_ZIP_CACHE, NODE_ZIP_URL], { stdio: "inherit" });
    if (!verifyZipHeader(NODE_ZIP_CACHE)) {
      throw new Error("Downloaded Node.js Windows archive failed ZIP validation.");
    }
  } else {
    log(`Using cached Node.js archive: ${NODE_ZIP_CACHE}`);
  }

  log("Extracting Windows x64 node.exe...");
  fs.rmSync(NODE_EXTRACT_DIR, { recursive: true, force: true });
  fs.mkdirSync(NODE_EXTRACT_DIR, { recursive: true });
  execFileSync("unzip", ["-q", "-o", NODE_ZIP_CACHE, "-d", NODE_EXTRACT_DIR], { stdio: "inherit" });

  const extractedNodeRoot = path.join(NODE_EXTRACT_DIR, NODE_ARCHIVE_NAME);
  const nodeExeSrc = path.join(extractedNodeRoot, "node.exe");
  if (!fs.existsSync(nodeExeSrc)) {
    throw new Error(`Expected ${nodeExeSrc} after extracting Node.js archive.`);
  }

  const targetNodeDir = path.join(RELEASE_DIR, "nodejs");
  fs.mkdirSync(targetNodeDir, { recursive: true });
  const nodeExeDst = path.join(targetNodeDir, "node.exe");
  fs.copyFileSync(nodeExeSrc, nodeExeDst);
  verifyPeHeader(nodeExeDst);

  for (const doc of ["LICENSE", "README.md"]) {
    const srcDoc = path.join(extractedNodeRoot, doc);
    if (fs.existsSync(srcDoc)) {
      fs.copyFileSync(srcDoc, path.join(targetNodeDir, doc));
    }
  }

  // 6. Install minimal production dependencies (only express)
  log(`Installing minimal production dependency (express ${expressVersion})...`);
  fs.rmSync(PROD_DEPS_DIR, { recursive: true, force: true });
  fs.mkdirSync(PROD_DEPS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PROD_DEPS_DIR, "package.json"),
    JSON.stringify(
      {
        name: "abuview-prod-deps",
        private: true,
        dependencies: {
          express: expressVersion,
        },
      },
      null,
      2
    ),
    "utf-8"
  );
  execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts"], {
    cwd: PROD_DEPS_DIR,
    stdio: "inherit",
  });
  copyDirRecursive(path.join(PROD_DEPS_DIR, "node_modules"), path.join(RELEASE_DIR, "node_modules"));

  // 7. Copy bridge, launcher, bat scripts, README, clean data, minimal package.json, empty runtime
  log("Copying bridge scripts, launchers, docs, and clean configuration...");
  for (const file of ["list_ports.ps1", "serial_bridge.ps1"]) {
    const src = path.join(ROOT, "bridge", file);
    if (fs.existsSync(src)) {
      writeTextCRLF(src, path.join(RELEASE_DIR, "bridge", file));
    }
  }

  for (const file of ["start.ps1", "stop.ps1"]) {
    const src = path.join(ROOT, "launcher", file);
    writeTextCRLF(src, path.join(RELEASE_DIR, "launcher", file), { requireAscii: true });
  }

  for (const bat of ["Start-ABUView.bat", "Stop-ABUView.bat"]) {
    writeTextCRLF(path.join(ROOT, bat), path.join(RELEASE_DIR, bat), { requireAscii: true });
  }

  writeTextCRLF(path.join(ROOT, "README-Portable.txt"), path.join(RELEASE_DIR, "README-Portable.txt"));

  // Copy only safe baseline config files (strip any sensitive keys if ever present)
  const targetDataDir = path.join(RELEASE_DIR, "data");
  fs.mkdirSync(targetDataDir, { recursive: true });
  for (const cfg of ["connection_config.json", "measurements_config.json"]) {
    const srcCfg = path.join(ROOT, "data", cfg);
    if (!fs.existsSync(srcCfg)) continue;
    const parsed = JSON.parse(fs.readFileSync(srcCfg, "utf-8"));
    if (cfg === "connection_config.json" && parsed && typeof parsed === "object") {
      delete parsed.password;
      delete parsed.lls_password;
    }
    fs.writeFileSync(path.join(targetDataDir, cfg), JSON.stringify(parsed, null, 2), "utf-8");
  }

  fs.mkdirSync(path.join(RELEASE_DIR, "runtime"), { recursive: true });

  fs.writeFileSync(
    path.join(RELEASE_DIR, "package.json"),
    JSON.stringify(
      {
        name: "abuview-meter-manager",
        version: appVersion,
        private: true,
        type: "module",
        main: "server.mjs",
        engines: {
          node: ">=20",
        },
      },
      null,
      2
    ),
    "utf-8"
  );

  // 8. Package into ABUView-Portable.zip with top-level ABUView-Portable/ folder
  log(`Creating ${ZIP_OUTPUT} ...`);
  fs.rmSync(ZIP_OUTPUT, { force: true });

  const pyScript = `
import os, sys, zipfile

release_root = sys.argv[1]
release_name = sys.argv[2]
zip_path = sys.argv[3]
src_dir = os.path.join(release_root, release_name)

with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        rel_root = os.path.relpath(root, release_root).replace(os.sep, "/")
        if not dirs and not files:
            zi = zipfile.ZipInfo(rel_root + "/")
            zi.external_attr = (0o40755 << 16) | 0x10
            zf.writestr(zi, b"")
        for fname in files:
            full_path = os.path.join(root, fname)
            arcname = os.path.relpath(full_path, release_root).replace(os.sep, "/")
            zf.write(full_path, arcname)
`;

  execFileSync("python3", ["-c", pyScript, RELEASE_ROOT, "ABUView-Portable", ZIP_OUTPUT], {
    stdio: "inherit",
  });

  const dirStats = getDirStats(RELEASE_DIR);
  const zipSize = fs.statSync(ZIP_OUTPUT).size;

  log("Portable build completed successfully!");
  log(`  Node.js runtime : v${NODE_VERSION} (Windows x64)`);
  log(`  Release folder  : ${RELEASE_DIR}`);
  log(`  Files bundled   : ${dirStats.files}`);
  log(`  Uncompressed    : ${formatMB(dirStats.bytes)}`);
  log(`  ZIP archive     : ${ZIP_OUTPUT}`);
  log(`  ZIP size        : ${formatMB(zipSize)}`);
}

main().catch((err) => {
  console.error("[portable] ERROR:", err.message || err);
  process.exit(1);
});
