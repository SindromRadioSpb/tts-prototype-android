/* Display-only bidi boundaries for recognized atoms in learning text.
 * No invisible characters are inserted; textContent, selection, speech and IDs stay canonical. */
(function (root) {
  "use strict";
  var ws = "[\\t \\u00a0\\u202f]";
  var number = "[+\\-\\u2212]?\\d+(?:[.,]\\d+)?";
  var power = "(?:[²³]|\\^[23])?";
  var unit = "(?:(?:km|cm|mm|m|км|см|мм|м)/" + ws + "*(?:sec|s|h|min|сек|с|ч|мин)" + power +
    "|%|°[CFСФ]?|km|cm|mm|kg|mg|ms|sec|min|Hz|kHz|MHz|kW|kN|MPa|Pa|N|J|W|V|A|m|g|s|h|км|см|мм|кг|мг|мс|сек|мин|кВт|кН|МПа|Па|Гц|Н|Дж|Вт|В|А|м|г|с|ч)";
  var date = "(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}|\\d{1,2}:\\d{2}(?::\\d{2})?)";
  var variable = "(?:\\u0394(?=[A-Za-z\\u0370-\\u03ff]))?[A-Za-z\\u0370-\\u03ff](?:[_₀-₉]?[0-9₀-₉]{1,3})?";
  var term = "(?:" + number + "|" + variable + ")";
  var relation = term + ws + "*[=<>≤≥≈±]" + ws + "*(?:" + number + ws + "*" + unit + "|" + term + ")";
  var exp = new RegExp("(^|[^\\p{L}\\p{N}_.,+\\-\\u2212/])(" + date + "|" + relation + "|" + number + ws + "*" + unit +
    "|[+\\-\\u2212]\\d+(?:[.,]\\d+)?)" + "(?![\\p{L}\\p{N}_/.,][\\p{L}\\p{N}_/]|[\\p{L}\\p{N}_/])", "gu");
  var htmlRe = /[&<>"']/g;
  var escaped = {"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"};
  function escape(value) { return value.replace(htmlRe, function (c) { return escaped[c]; }); }
  function spans(value) {
    var s = String(value == null ? "" : value), out = [];
    if (!/[0-9=<>≤≥≈±]/.test(s)) return out;
    exp.lastIndex = 0;
    var m;
    while ((m = exp.exec(s))) { var start = m.index + m[1].length; out.push({ start: start, end: start + m[2].length, text: m[2] }); }
    return out;
  }
  function html(value, escapeText) {
    var s = String(value == null ? "" : value), e = escapeText || escape, at = 0, out = "";
    spans(s).forEach(function (r) {
      out += e(s.slice(at, r.start)) + '<bdi class="lp-bidi-atom" dir="ltr" style="white-space:nowrap">' + e(r.text) + "</bdi>";
      at = r.end;
    });
    return out + e(s.slice(at));
  }
  function fragment(doc, value) {
    var frag = doc.createDocumentFragment(), s = String(value == null ? "" : value), at = 0;
    spans(s).forEach(function (r) {
      frag.appendChild(doc.createTextNode(s.slice(at, r.start)));
      var bdi = doc.createElement("bdi"); bdi.className = "lp-bidi-atom"; bdi.dir = "ltr"; bdi.style.whiteSpace = "nowrap";
      bdi.textContent = r.text; frag.appendChild(bdi); at = r.end;
    });
    frag.appendChild(doc.createTextNode(s.slice(at)));
    return frag;
  }
  var api = Object.freeze({ spans: spans, html: html, fragment: fragment });
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LearningBidi = api;
})(typeof window !== "undefined" ? window : null);
