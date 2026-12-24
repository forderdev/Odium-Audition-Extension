(function (global) {
  // Ortak arayüz parçaları: eleman kurucu, alttan açılan pencere, form, sanal liste.

  var doc = global.document;

  // el("button", { class: "x", text: "Tamam", onclick: fn, "aria-label": "…" }, [çocuklar])
  function el(tag, props, children) {
    var node = doc.createElement(tag);
    for (var k in props || {}) {
      var v = props[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    (children || []).forEach(function (c) { if (c) node.appendChild(typeof c === "string" ? doc.createTextNode(c) : c); });
    return node;
  }

  function icon(name) {
    var svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "ic");
    svg.setAttribute("aria-hidden", "true");
    var use = doc.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#i-" + name);
    svg.appendChild(use);
    return svg;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  function copy(text) {
    var active = doc.activeElement;
    try {
      var ta = el("textarea", { style: "position:fixed;top:0;opacity:0" });
      ta.value = text;
      (activeSheet() || doc.body).appendChild(ta);
      ta.select();
      var ok = doc.execCommand("copy");
      ta.parentNode.removeChild(ta);
      if (active && active.focus) active.focus();
      return ok;
    } catch (e) { return false; }
  }

  /* ---------------- alttan açılan pencere ---------------- */

  var stack = [];
  function activeSheet() { return stack.length ? stack[stack.length - 1].box : null; }

  function focusables(root) {
    return Array.prototype.filter.call(root.querySelectorAll("button, input, select, textarea, summary, [tabindex='0']"), function (n) {
      return !n.disabled && n.offsetParent !== null;
    });
  }

  // { title, body: [düğümler], full: tam boy, onClose } -> { box, body, close }
  function sheet(o) {
    var opener = doc.activeElement;
    var closed = false;
    var title = el("h2", { class: "sheet-title", text: o.title, tabindex: "-1" });
    var body = el("div", { class: "sheet-body" }, o.body);
    var box = el("div", { class: "sheet" + (o.full ? " full" : ""), role: "dialog", "aria-modal": "true", "aria-label": o.title }, [
      el("div", { class: "sheet-head" }, [title, el("button", { class: "icon-btn", type: "button", "aria-label": "Kapat", title: "Kapat (Esc)", onclick: close }, [icon("close")])]),
      body
    ]);
    var layer = el("div", { class: "layer", onmousedown: function (e) { if (e.target === layer) close(); } }, [box]);
    var self = { box: box, body: body, close: close };

    function close() {
      if (closed) return;
      closed = true;
      stack.splice(stack.indexOf(self), 1);
      layer.parentNode.removeChild(layer);
      if (opener && opener.focus && doc.body.contains(opener)) opener.focus();
      if (o.onClose) o.onClose();
    }

    box.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.stopPropagation(); close(); return; }
      if (e.key !== "Tab") return;
      var list = focusables(box);
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement === title)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    doc.body.appendChild(layer);
    stack.push(self);
    title.focus();
    return self;
  }

  function closeSheets() { stack.slice().reverse().forEach(function (s) { s.close(); }); }

  /* ---------------- form ---------------- */

  var fieldId = 0;

  // Alan: { name, label, type, value, hint, placeholder, autocomplete, optional, check(value, all) -> "" | hata }
  // submit(values) bir Promise döner; hata mesajı formun altında, düğmenin üstünde görünür.
  function form(o) {
    var inputs = {}, notes = {};
    var error = el("div", { class: "form-error", role: "alert" });
    var button = el("button", { class: "btn btn-primary block", type: "submit", text: o.button });
    var node = el("form", { class: "form", novalidate: true, autocomplete: "off" });

    o.fields.forEach(function (f) {
      var id = "f" + (++fieldId);
      var input = el("input", {
        id: id, class: "input", type: f.type || "text", placeholder: f.placeholder, spellcheck: "false",
        autocomplete: f.autocomplete || "off", autocapitalize: "none", "aria-describedby": id + "n"
      });
      if (f.value) input.value = f.value;
      var note = el("span", { class: "field-note", id: id + "n", text: f.hint || "" });
      var control = input;
      if (f.type === "password") {
        var eye = el("button", { class: "eye", type: "button", text: "Göster", "aria-pressed": "false", onclick: function () {
          var show = input.type === "password";
          input.type = show ? "text" : "password";
          eye.textContent = show ? "Gizle" : "Göster";
          eye.setAttribute("aria-pressed", String(show));
          input.focus();
        } });
        control = el("span", { class: "with-eye" }, [input, eye]);
      }
      function mark(problem) {
        note.textContent = problem || f.hint || "";
        note.classList.toggle("bad", !!problem);
        input.setAttribute("aria-invalid", problem ? "true" : "false");
      }
      input.addEventListener("input", function () {
        if (note.classList.contains("bad")) mark(f.check ? f.check(input.value, values()) : "");
      });
      inputs[f.name] = input;
      notes[f.name] = mark;
      node.appendChild(el("div", { class: "field" }, [
        el("label", { class: "field-label", for: id }, [f.label, f.optional ? el("span", { class: "optional", text: " (isteğe bağlı)" }) : null]), control, note
      ]));
    });
    (o.extra || []).forEach(function (n) { node.appendChild(n); });
    node.appendChild(error);
    node.appendChild(button);

    function values() {
      var v = {};
      for (var k in inputs) v[k] = inputs[k].value;
      return v;
    }
    function setBusy(busy) {
      button.disabled = busy;
      button.textContent = busy ? (o.busy || "Bekle…") : o.button;
      for (var k in inputs) inputs[k].disabled = busy;
    }
    function fail(message, help) {
      clear(error);
      if (!message) return;
      error.appendChild(doc.createTextNode(message));
      if (help) error.appendChild(help);
    }

    node.addEventListener("submit", function (e) {
      e.preventDefault();
      if (button.disabled) return;
      var v = values(), firstBad = null;
      o.fields.forEach(function (f) {
        var problem = f.check ? f.check(v[f.name], v) : "";
        if (!problem && !f.optional && !v[f.name].trim()) problem = "Bu alan boş kalamaz.";
        notes[f.name](problem);
        if (problem && !firstBad) firstBad = inputs[f.name];
      });
      fail("");
      if (firstBad) { firstBad.focus(); return; }
      setBusy(true);
      Promise.resolve().then(function () { return o.submit(v); }).then(function () { setBusy(false); }, function (err) {
        setBusy(false);
        fail(err && err.message ? err.message : String(err), o.errorHelp ? o.errorHelp(err) : null);
      });
    });

    return { node: node, inputs: inputs, fail: fail, focus: function () {
      for (var i = 0; i < o.fields.length; i++) { var n = inputs[o.fields[i].name]; if (!n.value) { n.focus(); return; } }
      inputs[o.fields[0].name].focus();
    } };
  }

  /* ---------------- sanal liste ---------------- */

  // Yalnızca görünen satırlar DOM'dadır: 5.000 replikte de anında açılır.
  function virtualList(rowHeight, render) {
    var count = 0, from = -1, to = -1, frame = 0;
    var inner = el("div", { class: "vlist-inner" });
    var node = el("div", { class: "vlist", tabindex: "-1" }, [inner]);

    function draw(force) {
      frame = 0;
      var h = node.clientHeight || 400;
      var a = Math.max(0, Math.floor(node.scrollTop / rowHeight) - 4), b = Math.min(count, Math.ceil((node.scrollTop + h) / rowHeight) + 4);
      if (!force && a === from && b === to) return;
      var focused = inner.contains(doc.activeElement) ? doc.activeElement.getAttribute("data-i") : null;
      from = a; to = b;
      clear(inner);
      for (var i = a; i < b; i++) {
        var row = render(i);
        row.style.top = i * rowHeight + "px";
        row.style.height = rowHeight + "px";
        row.setAttribute("data-i", i);
        inner.appendChild(row);
        if (focused === String(i) && row.focus) row.focus({ preventScroll: true });
      }
    }
    node.addEventListener("scroll", function () { if (!frame) frame = global.requestAnimationFrame(function () { draw(false); }); });

    return {
      node: node,
      set: function (n) { count = n; inner.style.height = n * rowHeight + "px"; draw(true); },
      reveal: function (i) { node.scrollTop = Math.max(0, i * rowHeight - node.clientHeight / 2 + rowHeight / 2); draw(true); }
    };
  }

  global.OdiumUI = { el: el, icon: icon, clear: clear, copy: copy, sheet: sheet, closeSheets: closeSheets, form: form, virtualList: virtualList };
})(window);
