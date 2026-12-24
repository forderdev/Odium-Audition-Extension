// jsx/host.jsx'i çalıştıracak kadar Audition: belgeler, track'ler, clip'ler, mixdown.
// Birim testleri ve arayüz denemesi aynı sahte Audition'ı kullanır.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function wavSeconds(file) {
  const b = fs.readFileSync(file);
  let pos = 12, rate = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString("ascii", pos, pos + 4), len = b.readUInt32LE(pos + 4);
    if (id === "fmt ") rate = b.readUInt32LE(pos + 16);
    if (id === "data") return Math.min(len, b.length - pos - 8) / rate;
    pos += 8 + len + (len & 1);
  }
  throw new Error("WAV değil");
}

function createFakeAudition(options) {
  const opt = options || {};
  const rate = 48000;
  let nextId = 1;
  const docs = [];
  const app = { version: "26.0", buildNumber: "1", documents: docs, activeDocument: null };
  const calls = [];

  const file = (p) => ({ fsName: p, exists: fs.existsSync(p), parent: { exists: fs.existsSync(path.dirname(p)), create: () => fs.mkdirSync(path.dirname(p), { recursive: true }) } });

  function clip(name, filePath, start, duration) {
    return { name, startTime: start, duration, link: { path: filePath } };
  }
  function track(name) {
    const clips = [];
    clips.add = (doc) => {
      const c = clip(doc.displayName, doc.path.fsName, 0, doc.duration);
      clips.push(c);
      return c;
    };
    return { name, mute: false, audioClips: clips };
  }
  function base(p) {
    return {
      id: nextId++, displayName: p ? path.basename(p) : "Adsız", path: p ? file(p) : null, sampleRate: rate, dirty: false,
      activate() { app.activeDocument = this; },
      closeDocument() { docs.splice(docs.indexOf(this), 1); }
    };
  }
  function openSession(p, trackCount) {
    const doc = base(p);
    doc.audioTracks = [];
    for (let i = 0; i < (trackCount || 4); i++) doc.audioTracks.push(track("Track " + (i + 1)));
    doc.saveDocument = function () { this.dirty = false; writeSesx(this, p); };
    doc.exportDocument = function (target) {
      const dir = path.join(path.dirname(target), path.basename(target, ".sesx") + "_CopiedFiles");
      fs.mkdirSync(dir, { recursive: true });
      const map = {};
      this.audioTracks.forEach((t) => t.audioClips.forEach((c) => {
        if (!map[c.link.path]) { map[c.link.path] = path.join(dir, path.basename(c.link.path)); fs.copyFileSync(c.link.path, map[c.link.path]); }
      }));
      writeSesx(this, target, map);
    };
    docs.push(doc);
    app.activeDocument = doc;
    if (p && fs.existsSync(p)) readSesx(doc, p); else if (p) writeSesx(doc, p);
    return doc;
  }
  // Sahte .sesx: gerçek <file> etiketleri + clip konumlarını taşıyan bir yorum satırı.
  function writeSesx(doc, target, map) {
    const to = (p) => (map ? map[p] : p);
    const files = [...new Set([].concat(...doc.audioTracks.map((t) => t.audioClips.map((c) => to(c.link.path)))))];
    const data = doc.audioTracks.map((t) => ({ name: t.name, clips: t.audioClips.map((c) => [c.name, path.relative(path.dirname(target), to(c.link.path)), c.startTime, c.duration]) }));
    fs.writeFileSync(target, "<sesx>" + files.map((f, i) => `<file id="${i}" absolutePath="${f}" relativePath="${path.relative(path.dirname(target), f)}"/>`).join("") + "<!--" + JSON.stringify(data) + "--></sesx>");
  }
  function readSesx(doc, p) {
    const m = /<!--(.*)-->/s.exec(fs.readFileSync(p, "utf8"));
    if (!m) return;
    JSON.parse(m[1]).forEach((t, i) => {
      doc.audioTracks[i].name = t.name;
      t.clips.forEach((c) => doc.audioTracks[i].audioClips.push(clip(c[0], path.resolve(path.dirname(p), c[1]), c[2], c[3])));
    });
  }

  app.openDocument = (param) => {
    calls.push("open " + param.path);
    if (/\.sesx$/i.test(param.path)) return openSession(param.path);
    const doc = base(param.path);
    doc.duration = Math.round(wavSeconds(param.path) * rate);
    docs.push(doc);
    app.activeDocument = doc;
    return doc;
  };
  app.isCommandEnabled = () => true;
  app.invokeCommand = (name) => {
    calls.push(name);
    if (name !== "Multitrack.MixdownAllToNewFile") return;
    const session = app.activeDocument;
    // Mixdown: susturulmamış track'lerdeki clip'leri konumlarına toplar (32-bit float mono).
    const clips = [].concat(...session.audioTracks.filter((t) => !t.mute).map((t) => t.audioClips.slice()));
    const end = Math.max(...clips.map((c) => c.startTime + c.duration));
    const mix = new Float32Array(end);
    clips.forEach((c) => {
      const b = fs.readFileSync(c.link.path);
      const at = b.indexOf("data") + 8;
      for (let i = 0; i < c.duration && at + i * 2 + 1 < b.length; i++) mix[c.startTime + i] += b.readInt16LE(at + i * 2) / 32768;
    });
    const doc = base("");
    doc.duration = end;
    doc.saveAs = (p) => {
      const head = Buffer.alloc(44);
      head.write("RIFF", 0); head.writeUInt32LE(36 + end * 4, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
      head.writeUInt16LE(3, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 4, 28);
      head.writeUInt16LE(4, 32); head.writeUInt16LE(32, 34); head.write("data", 36); head.writeUInt32LE(end * 4, 40);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, Buffer.concat([head, Buffer.from(mix.buffer)]));
    };
    docs.push(doc);
    app.activeDocument = doc;
  };

  function FileCtor(p) { Object.assign(this, file(p)); }
  const context = vm.createContext({
    app, $: { sleep() {}, version: "4.5" }, File: FileCtor,
    DocumentOpenParameter: function (p) { this.path = p; },
    MultitrackSaveParameter: function () {}, MultitrackExportParameter: function () {}
  });
  vm.runInContext(fs.readFileSync(opt.hostPath || path.join(__dirname, "..", "..", "jsx", "host.jsx"), "utf8"), context, { filename: "host.jsx" });

  return {
    app, calls, openSession,
    // Seslendirenin yaptığı iş: verilen orijinal clip'in altına kayıt koyar.
    addRecording(doc, trackIndex, filePath, startSeconds) {
      const c = clip(path.basename(filePath, ".wav"), filePath, Math.round(startSeconds * rate), Math.round(wavSeconds(filePath) * rate));
      doc.audioTracks[trackIndex].audioClips.push(c);
      return c;
    },
    evalScript(script) {
      try { const r = vm.runInContext(script, context); return r === undefined ? "undefined" : String(r); } catch (e) { return "EvalScript error."; }
    }
  };
}

module.exports = { createFakeAudition };
