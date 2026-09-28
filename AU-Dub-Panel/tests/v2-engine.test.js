const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

function loadProjectStore() {
  const sourcePath = path.join(__dirname, "..", "client", "js", "projectStore.js");
  const window = { require };
  const context = vm.createContext({ window, console, Promise, Date, JSON, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(sourcePath, "utf8"), context, { filename: sourcePath });
  return window.ProjectStore;
}

const PS = loadProjectStore();
// vm bağlamındaki diziler farklı realm; karşılaştırmadan önce düz JSON yap.
const same = (actual, expected) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
const FFMPEG = PS.resolveFfmpegPath();

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function ff(args) {
  const r = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("ffmpeg: " + r.stderr);
}

function meanDb(file) {
  const r = spawnSync(FFMPEG, ["-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  const m = /mean_volume:\s*(-?[\d.]+)/.exec(r.stderr);
  return m ? Number(m[1]) : null;
}

// PCM WAV başlığını elle yazar (araya LIST chunk koyarak).
function writeWav(file, { seconds, sampleRate = 48000, channels = 1, bits = 16, extraChunk = true }) {
  const frames = Math.round(seconds * sampleRate);
  const blockAlign = channels * bits / 8;
  const dataSize = frames * blockAlign;
  const list = extraChunk ? Buffer.concat([Buffer.from("LIST"), u32(10), Buffer.from("INFOabcdef")]) : Buffer.alloc(0);
  const fmt = Buffer.concat([Buffer.from("fmt "), u32(16), u16(1), u16(channels), u32(sampleRate), u32(sampleRate * blockAlign), u16(blockAlign), u16(bits)]);
  const data = Buffer.concat([Buffer.from("data"), u32(dataSize), Buffer.alloc(dataSize)]);
  const body = Buffer.concat([Buffer.from("WAVE"), fmt, list, data]);
  fs.writeFileSync(file, Buffer.concat([Buffer.from("RIFF"), u32(body.length), body]));
}
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function u16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }

test("readAudioHeaderDuration reads WAV with extra chunks, returns null for junk", (t) => {
  const dir = tmpDir(t, "odium-dur-");
  const wav = path.join(dir, "a.wav");
  writeWav(wav, { seconds: 2.5, channels: 2, bits: 24 });
  assert.equal(PS.readAudioHeaderDuration(wav), 2.5);
  const junk = path.join(dir, "b.wav");
  fs.writeFileSync(junk, "not audio at all");
  assert.equal(PS.readAudioHeaderDuration(junk), null);
});

test("readAudioHeaderDuration reads ffmpeg WAV (float) and AIFF", { skip: !FFMPEG }, (t) => {
  const dir = tmpDir(t, "odium-dur-ff-");
  const wav = path.join(dir, "Çağrı İş.wav");
  const aif = path.join(dir, "x.aiff");
  ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=3.2:sample_rate=44100", "-c:a", "pcm_f32le", wav]);
  ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=1.75:sample_rate=48000", aif]);
  assert.equal(PS.readAudioHeaderDuration(wav), 3.2);
  assert.equal(PS.readAudioHeaderDuration(aif), 1.75);
});

test("buildProjectFromFolder uses header durations and honors projectRootPath", async (t) => {
  const dir = tmpDir(t, "odium-build-");
  const originals = path.join(dir, "Orijinaller");
  fs.mkdirSync(path.join(originals, "alt"), { recursive: true });
  writeWav(path.join(originals, "line_10.wav"), { seconds: 1 });
  writeWav(path.join(originals, "line_2.wav"), { seconds: 2 });
  writeWav(path.join(originals, "alt", "line_3.wav"), { seconds: 3 });
  const sessionDir = path.join(dir, "Session");
  const project = await PS.buildProjectFromFolder(originals, { projectRootPath: sessionDir, gapSeconds: 5 });
  assert.equal(project.projectRootPath.replace(/\\/g, "/"), sessionDir.replace(/\\/g, "/"));
  assert.equal(project.folders.metadata, ".odium");
  same(project.lines.map((l) => l.originalName), ["line_2.wav", "line_3.wav", "line_10.wav"]);
  same(project.lines.map((l) => l.originalDuration), [2, 3, 1]);
  same(project.lines.map((l) => l.timelineStart), [0, 7, 15]);
  const saved = PS.saveProject(project);
  assert.ok(saved.endsWith("/.odium/project.json"));
  // Seslendirmenin session klasörü boş Audio klasörleriyle kirlenmez.
  assert.equal(fs.existsSync(path.join(sessionDir, "Audio")), false);
  assert.equal(PS.findSessionProject(path.join(sessionDir, "x.sesx")), saved);
});

function liveTake(id, start, end) {
  return { takeId: id, duration: end - start, mixStart: start, mixEnd: end, sourceKind: "live_recording", isSelected: true };
}

test("splitMixAsync cuts exact recorded ranges (never trimmed), levels to original, skips unmatched", { skip: !FFMPEG }, async (t) => {
  const root = tmpDir(t, "odium-split-");
  const orig1 = path.join(root, "o1.wav");
  const orig2 = path.join(root, "o2.wav");
  ff(["-f", "lavfi", "-i", "sine=frequency=300:duration=1:sample_rate=48000", "-af", "volume=-12dB", orig1]);
  ff(["-f", "lavfi", "-i", "sine=frequency=300:duration=1:sample_rate=48000", "-af", "volume=-24dB", orig2]);
  // Mix: 1s sessizlik, 4s ton (take 1, orijinalden UZUN), 2s sessizlik, 2s ton (take 2)
  const mix = path.join(root, "mix.wav");
  ff(["-f", "lavfi", "-i", "sine=frequency=500:duration=9:sample_rate=48000",
    "-af", "volume=-6dB,volume=enable='lt(t,1)+between(t,5,7)':volume=0", "-c:a", "pcm_f32le", mix]);
  const project = {
    projectId: "p", projectName: "P", projectRootPath: root, gapSeconds: 6,
    folders: { metadata: ".odium" },
    lines: [
      { lineId: "line_0001", originalName: "Birinci.wav", exportName: "Birinci.wav", originalAbsolutePath: orig1, originalDuration: 1, selectedTakeId: "t1", takes: [liveTake("t1", 1, 5)] },
      { lineId: "line_0002", originalName: "İkinci.wav", exportName: "İkinci.wav", originalAbsolutePath: orig2, originalDuration: 1, selectedTakeId: "t2", takes: [liveTake("t2", 7, 9)] },
      { lineId: "line_0003", originalName: "Kayıtsız.wav", exportName: "Kayıtsız.wav", originalAbsolutePath: orig2, originalDuration: 1, selectedTakeId: null, takes: [] }
    ]
  };
  const phases = [];
  const r = await PS.splitMixAsync(project, mix, { levelMatch: true, onProgress: (p) => phases.push(p.phase) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.split, 2);
  same(r.skipped, ["Kayıtsız.wav"]);
  assert.equal(r.leveled, 2);
  assert.ok(phases.includes("split"));

  const out1 = path.join(root, "Audio", "Takes", "Birinci__mixsplit.wav");
  const out2 = path.join(root, "Audio", "Takes", "İkinci__mixsplit.wav");
  assert.equal(PS.readAudioHeaderDuration(out1), 4); // kayıt süresi korunur (orijinal 1 sn)
  assert.equal(PS.readAudioHeaderDuration(out2), 2);
  assert.ok(Math.abs(meanDb(out1) - meanDb(orig1)) < 0.6, "parça 1 orijinal düzeyine çekilmeli");
  assert.ok(Math.abs(meanDb(out2) - meanDb(orig2)) < 0.6, "parça 2 orijinal düzeyine çekilmeli");
  // Parçalar take olarak bağlanır.
  const take1 = PS.getSelectedTake(project.lines[0]);
  assert.equal(take1.sourceKind, "mix_split");
  assert.equal(take1.duration, 4);

  // Export: kaydı olmayan replik ORİJİNAL ile doldurulmaz.
  const outDir = path.join(root, "Teslim");
  const ex = await PS.exportLinesAsync(project, { presetId: "game_wav_48k_16_mono", outDir });
  assert.equal(ex.exported, 2);
  same(ex.skipped.map((s) => s.name), ["Kayıtsız.wav"]);
  same(fs.readdirSync(outDir).sort(), ["Birinci.wav", "İkinci.wav"].sort());
  assert.equal(PS.readAudioHeaderDuration(path.join(outDir, "Birinci.wav")), 4);
});

test("splitMixAsync refuses a mixdown shorter than the last recording", { skip: !FFMPEG }, async (t) => {
  const root = tmpDir(t, "odium-short-");
  const mix = path.join(root, "mix.wav");
  ff(["-f", "lavfi", "-i", "sine=duration=3:sample_rate=48000", mix]);
  const project = {
    projectId: "p", projectName: "P", projectRootPath: root, folders: { metadata: ".odium" },
    lines: [{ lineId: "line_0001", originalName: "a.wav", exportName: "a.wav", selectedTakeId: "t", takes: [liveTake("t", 2, 6)] }]
  };
  await assert.rejects(PS.splitMixAsync(project, mix, {}), (e) => e.code === "MIX_TOO_SHORT");
});

test("finalizePackageAsync + openPackageAsync round trip (Audition session copy layout)", async (t) => {
  const dir = tmpDir(t, "odium-pkg-");
  const sessionDir = path.join(dir, "Oturum");
  const originals = path.join(dir, "Orijinaller");
  fs.mkdirSync(path.join(originals, "b"), { recursive: true });
  writeWav(path.join(originals, "Çağrı.wav"), { seconds: 1 });
  writeWav(path.join(originals, "ayni.wav"), { seconds: 1 });
  writeWav(path.join(originals, "b", "ayni.wav"), { seconds: 2 });
  const project = await PS.buildProjectFromFolder(originals, { projectRootPath: sessionDir });
  project.lines[0].takes = [Object.assign(liveTake("t1", 0, 3), { liveFilePath: "C:/X/Oturum_Recorded/kayit_001.wav" })];
  project.lines[0].selectedTakeId = "t1";
  PS.saveProject(project);

  const stage = PS.preparePackage(project, path.join(sessionDir, "Oturum.sesx"));
  // Audition'ın exportDocument çıktısını taklit et.
  const copied = path.join(stage.stagingDir, "Oturum_CopiedFiles");
  fs.mkdirSync(copied, { recursive: true });
  fs.mkdirSync(path.join(stage.stagingDir, "Backup"));
  fs.writeFileSync(path.join(stage.stagingDir, "Backup", "old.sesx"), "x");
  for (const n of ["Çağrı.wav", "ayni.wav", "kayit_001.wav"]) fs.copyFileSync(path.join(originals, n === "kayit_001.wav" ? "Çağrı.wav" : n), path.join(copied, n));
  fs.writeFileSync(path.join(copied, "kayit_001.pkf"), "peaks");
  fs.writeFileSync(stage.sesxTarget, '<sesx><file relativePath="Oturum_CopiedFiles/Çağrı.wav"/><file relativePath="Oturum_CopiedFiles/kayit_001.wav"/></sesx>');

  const r = await PS.finalizePackageAsync(project, stage);
  assert.ok(fs.existsSync(r.zipPath));
  assert.equal(fs.existsSync(stage.stagingDir), false, "hazırlık klasörü silinmeli");
  assert.equal(r.originalsFromSession, 1);
  assert.equal(r.originalsCopied, 2, "adı çakışan iki orijinal .odium/originals'a kopyalanır");
  same(r.missingOriginals, []);

  // Mixçi: zip'i aç
  const mixerDir = path.join(dir, "Mixci");
  fs.mkdirSync(mixerDir);
  const zipCopy = path.join(mixerDir, path.basename(r.zipPath));
  fs.copyFileSync(r.zipPath, zipCopy);
  const opened = await PS.openPackageAsync(zipCopy);
  assert.ok(opened.extractedTo);
  assert.ok(opened.sesxPath.endsWith("/Oturum.sesx"));
  assert.equal(fs.existsSync(path.join(opened.root, "Backup")), false);
  assert.equal(fs.existsSync(path.join(opened.root, "Oturum_CopiedFiles", "kayit_001.pkf")), false);
  assert.ok(fs.existsSync(path.join(opened.root, "OKU_BENI.txt")));

  const loaded = PS.loadProjectFromPath(opened.projectJsonPath);
  assert.equal(loaded.folders.metadata, ".odium");
  assert.equal(loaded.projectRootPath, opened.root);
  assert.equal(loaded.sessionFile, "Oturum.sesx");
  assert.equal(loaded.lines[0].originalAbsolutePath, null);
  assert.equal(loaded.lines[0].takes[0].packagedFilePath, "Oturum_CopiedFiles/kayit_001.wav");
  for (const line of loaded.lines) {
    assert.ok(fs.existsSync(path.join(opened.root, line.originalRelativePath)), line.originalRelativePath);
  }
  // İkinci kez açmak aynı klasörü kullanır (mixçinin işi kaybolmaz).
  const again = await PS.openPackageAsync(zipCopy);
  assert.equal(again.root, opened.root);
  assert.equal(again.extractedTo, "");
});

test("openPackageAsync finds legacy .audub packages nested one folder deep", async (t) => {
  const dir = tmpDir(t, "odium-legacy-");
  const root = path.join(dir, "Paket", "Paket");
  fs.mkdirSync(path.join(root, ".audub"), { recursive: true });
  fs.writeFileSync(path.join(root, ".audub", "project.json"), JSON.stringify({ lines: [] }));
  fs.writeFileSync(path.join(root, "S.sesx"), "<sesx/>");
  const info = await PS.openPackageAsync(path.join(dir, "Paket"));
  assert.equal(info.root, root.replace(/\\/g, "/"));
  assert.ok(info.projectJsonPath.endsWith("/.audub/project.json"));
  const loaded = PS.loadProjectFromPath(info.projectJsonPath);
  assert.equal(loaded.folders.metadata, ".audub");
  await assert.rejects(PS.openPackageAsync(dir + "/yok.zip"));
});

test("alignTakesFromLiveClips (position) assigns by slot: a missing recording does not shift the others", () => {
  const lines = ["a.wav", "b.wav", "c.wav", "d.wav"].map((n, i) => ({
    lineId: "line_000" + (i + 1), originalName: n, originalDuration: 2, timelineStart: i * 8, takes: [], selectedTakeId: null
  }));
  const project = { projectRootPath: "", gapSeconds: 6, lines };
  // b.wav kaydedilmedi; c.wav iki parça (delete silence); d.wav orijinalden biraz önce başlamış.
  const recs = [
    { name: "r1", startSeconds: 0.1, durationSeconds: 5 },
    { name: "r3a", startSeconds: 16.2, durationSeconds: 1 },
    { name: "r3b", startSeconds: 18, durationSeconds: 2.5 },
    { name: "r4", startSeconds: 23.6, durationSeconds: 9 }
  ];
  const originals = lines.map((l) => ({ name: l.originalName.replace(".wav", ""), startSeconds: l.timelineStart }));
  const r = PS.alignTakesFromLiveClips(project, recs, { mode: "position", originalClips: originals });
  assert.equal(r.attached, 3);
  assert.equal(r.unmatched, 1);
  assert.equal(r.extraClips, 0);
  const sel = lines.map((l) => PS.getSelectedTake(l));
  assert.equal(sel[1], null);
  same([sel[0].mixStart, sel[0].mixEnd], [0.1, 5.1]);
  same([sel[2].mixStart, sel[2].mixEnd], [16.2, 20.5]);
  assert.equal(sel[2].segments.length, 2);
  same([sel[3].mixStart, sel[3].mixEnd], [23.6, 32.6]);
  // Kayıt silinip yeniden eşlenirse eski eşleme kalmaz.
  const r2 = PS.alignTakesFromLiveClips(project, recs.slice(0, 1), { mode: "position", originalClips: originals });
  assert.equal(r2.attached, 1);
  assert.equal(PS.getSelectedTake(lines[3]), null);
  assert.equal(lines[3].takes.length, 0);
});

test("buildProjectFromMatchedTracks: a recording that starts slightly before its original stays with it", () => {
  const t1 = [
    { name: "a", startSeconds: 0, durationSeconds: 2, filePath: "" },
    { name: "b", startSeconds: 8, durationSeconds: 2, filePath: "" },
    { name: "c", startSeconds: 16, durationSeconds: 2, filePath: "" }
  ];
  const t2 = [
    { name: "r1", startSeconds: 0.2, durationSeconds: 3 },
    { name: "r2", startSeconds: 7.7, durationSeconds: 3 },   // orijinalden 0.3 sn önce
    { name: "r3", startSeconds: 16.1, durationSeconds: 1 },
    { name: "r3b", startSeconds: 17.5, durationSeconds: 1 }  // aynı replikte ikinci parça
  ];
  const p = PS.buildProjectFromMatchedTracks(t1, t2, { rootDir: "C:/x" });
  same(p.lines.map((l) => l.originalName), ["a", "b", "c"]);
  same(p.lines.map((l) => [l.takes[0].mixStart, l.takes[0].mixEnd]), [[0.2, 3.2], [7.7, 10.7], [16.1, 18.5]]);
  assert.equal(p.matchInfo.multiClipLines, 1);
});

test("splitMixAsync can re-split after the mix changes (bounds survive the first split)", { skip: !FFMPEG }, async (t) => {
  const root = tmpDir(t, "odium-resplit-");
  const mix = path.join(root, "mix.wav");
  ff(["-f", "lavfi", "-i", "sine=duration=6:sample_rate=48000", "-c:a", "pcm_f32le", mix]);
  const project = {
    projectId: "p", projectName: "P", projectRootPath: root, folders: { metadata: ".odium" },
    lines: [{ lineId: "line_0001", originalName: "a.wav", exportName: "a.wav", selectedTakeId: "t", takes: [liveTake("t", 1, 4.5)] }]
  };
  const first = await PS.splitMixAsync(project, mix, { levelMatch: false });
  assert.equal(first.split, 1);
  const second = await PS.splitMixAsync(project, mix, { levelMatch: false });
  assert.equal(second.split, 1);
  const line = project.lines[0];
  assert.equal(line.takes.filter((tk) => tk.sourceKind === "mix_split").length, 1, "eski parça take'leri birikmez");
  same([PS.getSelectedTake(line).mixStart, PS.getSelectedTake(line).mixEnd], [1, 4.5]);
  assert.equal(PS.readAudioHeaderDuration(path.join(root, "Audio", "Takes", "a__mixsplit.wav")), 3.5);
});

test("buildProjectFromOriginalTrack rebuilds a lost project from the live ORIGINAL_REF clips, alignment still works", (t) => {
  const origClips = [
    { name: "b", startSeconds: 9.5, durationSeconds: 3, filePath: String.raw`D:\Orj\b.wav` },
    { name: "a", startSeconds: 0, durationSeconds: 3.5, filePath: String.raw`D:\Orj\a.wav` },
    { name: "c", startSeconds: 18.5, durationSeconds: 1, filePath: "" }
  ];
  const p = PS.buildProjectFromOriginalTrack(origClips, { rootDir: "C:/Oturum" });
  same(p.lines.map((l) => [l.originalName, l.timelineStart, l.originalAbsolutePath]),
    [["a.wav", 0, "D:/Orj/a.wav"], ["b.wav", 9.5, "D:/Orj/b.wav"], ["c.wav", 18.5, null]]);
  assert.equal(p.gapSeconds, 6);
  assert.equal(p.folders.metadata, ".odium");
  const recs = [{ name: "r1", startSeconds: 0.3, durationSeconds: 8 }, { name: "r3", startSeconds: 18.4, durationSeconds: 5 }];
  const r = PS.alignTakesFromLiveClips(p, recs, { mode: "position", originalClips: origClips });
  assert.equal(r.attached, 2);
  assert.equal(PS.getSelectedTake(p.lines[1]), null);
  same([PS.getSelectedTake(p.lines[2]).mixStart, PS.getSelectedTake(p.lines[2]).mixEnd], [18.4, 23.4]);
});

test("sessionMediaSummary counts only media the session references; prunePackageZips keeps the newest", (t) => {
  const dir = tmpDir(t, "odium-media-");
  fs.mkdirSync(path.join(dir, "S", "rec"), { recursive: true });
  fs.writeFileSync(path.join(dir, "S", "rec", "a.wav"), Buffer.alloc(1000));
  fs.writeFileSync(path.join(dir, "big.wav"), Buffer.alloc(5000));
  fs.writeFileSync(path.join(dir, "S", "unrelated.wav"), Buffer.alloc(99999)); // session klasöründe ama kullanılmıyor
  const sesx = path.join(dir, "S", "S.sesx");
  fs.writeFileSync(sesx, String.raw`<sesx><file absolutePath="X:\yok\a.wav" relativePath="rec/a.wav"/><file absolutePath="${path.join(dir, "big.wav")}" relativePath="../big.wav"/><file absolutePath="X:\gone.wav" relativePath="gone.wav"/></sesx>`);
  const m = PS.sessionMediaSummary(sesx);
  assert.equal(m.count, 2);
  assert.equal(m.totalBytes, 6000);
  assert.equal(m.missing.length, 1);
  assert.equal(m.largest[0].size, 5000);

  for (const n of ["S_Odium_20260101_000000.zip", "S_Odium_20260102_000000.zip", "Baska_Odium_20260101_000000.zip", "S_benim.zip"]) {
    fs.writeFileSync(path.join(dir, "S", n), "z");
  }
  assert.equal(PS.prunePackageZips(path.join(dir, "S", "S_Odium_20260102_000000.zip")), 1);
  same(fs.readdirSync(path.join(dir, "S")).filter((f) => f.endsWith(".zip")).sort(),
    ["Baska_Odium_20260101_000000.zip", "S_Odium_20260102_000000.zip", "S_benim.zip"]);
});

test("freeDiskBytes returns a positive number for the temp drive", async () => {
  const free = await PS.freeDiskBytes(os.tmpdir());
  assert.ok(free > 0);
});
