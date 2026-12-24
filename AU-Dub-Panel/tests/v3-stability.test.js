// 3.0: çökme ve donma kaynakları için testler.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { createFakeAudition } = require("./helpers/fakeAudition.js");

const client = (f) => path.join(__dirname, "..", "client", "js", f);

function load(file, window, more) {
  const context = vm.createContext({ window, console, Promise, Date, JSON, setTimeout, clearTimeout, ...more });
  vm.runInContext(fs.readFileSync(client(file), "utf8"), context, { filename: file });
  return window;
}
const PS = load("projectStore.js", { require }).ProjectStore;

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odium-v3-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTone(file, seconds, { channels = 1, amp = 0.3, rate = 48000 } = {}) {
  const frames = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + frames * channels * 2);
  b.write("RIFF", 0); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(frames * channels * 2, 40);
  for (let i = 0; i < frames * channels; i++) b.writeInt16LE(Math.round(Math.sin(i / 17) * amp * 32767 * (0.5 + 0.5 * Math.sin(i / 9000))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

function bridgeFor(audition, evalScript) {
  const window = {};
  window.CSInterface = function () {};
  window.CSInterface.prototype.evalScript = evalScript || ((script, cb) => setTimeout(() => cb(audition.evalScript(script)), 0));
  window.CSInterface.prototype.getSystemPath = () => "";
  return load("auditionBridge.js", window).AuditionBridge;
}

test("proje kaydı yarıda kalırsa proje kaybolmaz: bozuk dosyada son yedekten devam edilir", (t) => {
  const root = tmpDir(t);
  const project = { projectRootPath: root, folders: { metadata: ".odium" }, lines: [{ lineId: "line_0001", takes: [] }] };
  const json = PS.saveProject(project);
  project.lines.push({ lineId: "line_0002", takes: [] });
  PS.saveProject(project);
  assert.deepEqual(fs.readdirSync(path.join(root, ".odium")).sort(), ["export-presets.json", "project.json", "project.json.bak"]);
  assert.equal(PS.loadProjectFromPath(json).lines.length, 2);

  const full = fs.readFileSync(json, "utf8");
  fs.writeFileSync(json, full.slice(0, full.length / 2));
  const recovered = PS.loadProjectFromPath(json);
  assert.equal(recovered.lines.length, 1);
  assert.equal(recovered.recoveredFromBackup, true);

  fs.writeFileSync(json + ".bak", "");
  assert.throws(() => PS.loadProjectFromPath(json), (e) => e.code === "PROJECT_CORRUPT");
});

test("uzun kayıtlar parça parça işlenir ve sonuç bit bit aynı kalır", async (t) => {
  async function run(blockFrames) {
    const root = tmpDir(t);
    const lines = [];
    for (let i = 0; i < 3; i++) {
      writeTone(path.join(root, "o" + i + ".wav"), 1.3 + i * 0.4, { channels: 2, amp: 0.1 + i * 0.2 });
      lines.push({
        lineId: "line_" + i, originalName: "o" + i + ".wav", exportName: "o" + i + ".wav", originalAbsolutePath: path.join(root, "o" + i + ".wav"), selectedTakeId: "t" + i,
        takes: [{ takeId: "t" + i, lineId: "line_" + i, sourceKind: "live_recording", mixStart: i * 3 + 0.123, mixEnd: i * 3 + 2.3 + i * 0.1, duration: 2 }]
      });
    }
    const mix = path.join(root, "mix.wav");
    writeTone(mix, 12, { channels: 2, amp: 0.25 });
    const res = await PS.splitMixAsync({ projectRootPath: root, folders: { metadata: ".odium" }, gapSeconds: 1, lines }, mix, { ffmpegPath: "yok", blockFrames });
    assert.equal(res.split, 3, JSON.stringify(res.failed));
    assert.equal(res.leveled, 3);
    return lines.map((l) => fs.readFileSync(path.join(root, "Audio", "Takes", l.originalName.replace(".wav", "__mixsplit.wav"))));
  }
  const whole = await run(undefined);
  const blocks = await run(7001);
  whole.forEach((b, i) => assert.ok(b.equals(blocks[i]), "parça " + i));
});

test("zip yarıda kesilirse eksik klasör bir sonraki denemede paket sanılmaz", async (t) => {
  const root = tmpDir(t);
  const zip = path.join(root, "Bölüm 1_Odium.zip");
  fs.writeFileSync(zip, "zip");
  const put = (dest) => {
    fs.mkdirSync(path.join(dest, ".odium"), { recursive: true });
    fs.writeFileSync(path.join(dest, ".odium", "project.json"), JSON.stringify({ lines: [] }));
  };
  await assert.rejects(PS.openPackageAsync(zip, { extractZip: async (_z, dest) => { put(dest); throw new Error("disk doldu"); } }), (e) => e.code === "ZIP_FAILED");
  assert.deepEqual(fs.readdirSync(root), ["Bölüm 1_Odium.zip"]);
  const ok = await PS.openPackageAsync(zip, { extractZip: async (_z, dest) => { put(dest); fs.writeFileSync(path.join(dest, "Bölüm 1.sesx"), "x"); } });
  assert.ok(ok.sesxPath.endsWith("Bölüm 1_Odium/Bölüm 1.sesx"));
});

test("Gezgin açılamazsa panel düşmez", async () => {
  PS.revealFolder("/yok/boyle");
  PS.revealFile("/yok/boyle/a.zip");
  await new Promise((r) => setTimeout(r, 60)); // yakalanmayan "error" olayı testi burada düşürürdü
});

test("95 replik gruplar halinde aynı track'e doğru konumlara dizilir", async (t) => {
  const root = tmpDir(t);
  const src = path.join(root, "a.wav");
  writeTone(src, 0.05);
  const au = createFakeAudition();
  const doc = au.openSession(path.join(root, "S.sesx"));
  Object.defineProperty(doc.audioTracks[0], "name", { get: () => "Track 1", set: () => {} }); // adlandırma tutmasa bile
  const bridge = bridgeFor(au);
  const seen = [];
  const payload = {
    sessionPath: path.join(root, "S.sesx"), trackOrder: ["ORIGINAL_REF"], refuseIfTrackHasClips: "ORIGINAL_REF",
    clips: Array.from({ length: 95 }, (_, i) => ({ trackName: "ORIGINAL_REF", startSeconds: i * 2, sourcePath: src, clipName: "r" + i, lineId: "l" + i }))
  };
  payload.clips[50].sourcePath = path.join(root, "yok.wav");
  const r = await bridge.placeClips(payload, (d, n) => seen.push(d + "/" + n));
  assert.deepEqual(seen, ["40/95", "80/95", "95/95"]);
  assert.equal(r.code, "PARTIAL");
  assert.equal(r.extra.placed, 94);
  assert.equal(r.extra.failures.length, 1);
  assert.match(r.extra.failures[0], /r50/);
  assert.deepEqual(doc.audioTracks.map((x) => x.audioClips.length), [94, 0, 0, 0]);
  assert.equal(doc.audioTracks[0].audioClips[93].startTime, 94 * 2 * 48000);
  assert.equal(au.app.activeDocument, doc);
});

test("dolu track'e ikinci kez dizilmez", async (t) => {
  const root = tmpDir(t);
  const src = path.join(root, "a.wav");
  writeTone(src, 0.05);
  const au = createFakeAudition();
  au.openSession(path.join(root, "S.sesx"));
  const payload = { trackOrder: ["ORIGINAL_REF"], refuseIfTrackHasClips: "ORIGINAL_REF", clips: [{ trackName: "ORIGINAL_REF", startSeconds: 0, sourcePath: src }] };
  assert.equal((await bridgeFor(au).placeClips(payload)).ok, true);
  assert.equal((await bridgeFor(au).placeClips(payload)).code, "TRACK_NOT_EMPTY");
});

test("yarım kalan mixdown'dan sonra orijinal track kalıcı susturulmuş kalmaz", async (t) => {
  const root = tmpDir(t);
  const src = path.join(root, "a.wav");
  writeTone(src, 0.05);
  const au = createFakeAudition();
  const doc = au.openSession(path.join(root, "S.sesx"));
  doc.audioTracks[0].name = "ORIGINAL_REF";
  au.addRecording(doc, 0, src, 0);
  au.addRecording(doc, 1, src, 0);
  const bridge = bridgeFor(au);
  assert.equal((await bridge.mixdownStart("", ["ORIGINAL_REF"])).ok, true);
  assert.equal(doc.audioTracks[0].mute, true);
  // panel bu anda kapandı; kullanıcı yeniden açıp tekrar denedi
  assert.equal((await bridge.mixdownStart("", ["ORIGINAL_REF"])).ok, true);
  assert.equal((await bridge.mixdownFinish("", true)).ok, true);
  assert.equal(doc.audioTracks[0].mute, false);
  assert.equal(au.app.documents.length, 1);
});

test("clip adındaki denetim karakteri yanıtı bozmaz", async (t) => {
  const root = tmpDir(t);
  const src = path.join(root, "a.wav");
  writeTone(src, 0.05);
  const au = createFakeAudition();
  const doc = au.openSession(path.join(root, "S.sesx"));
  au.addRecording(doc, 1, src, 1).name = "rep\u0001lik\u001f \"1\"";
  const r = await bridgeFor(au).readTakeClips({ auto: true });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.extra.clips[0].name, "rep lik  \"1\"");
});

test("Audition yanıt vermezse çağrı sonsuza dek beklemez; yanıt gelince panel toparlar", async () => {
  const waiting = [];
  const window = {};
  window.CSInterface = function () {};
  window.CSInterface.prototype.evalScript = (_s, cb) => waiting.push(cb);
  const bridge = load("auditionBridge.js", window, { setTimeout: (fn, ms) => setTimeout(fn, ms / 1000) }).AuditionBridge;
  const r = await bridge.getSessionInfo("");
  assert.equal(r.code, "HOST_BUSY");
  assert.equal(bridge.isWaiting(), true);
  waiting.shift()("AU_OK");
  assert.equal(bridge.isWaiting(), false);
});
