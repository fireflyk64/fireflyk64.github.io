// Micropolis Together on a phone. GPL-3.0-or-later, see LICENSE.txt.
//
// The user, 2026-12-12: "really slick mobile controls", "mobile should be sideways properly", "and should
// always be in isometric". A phone's page is sideways whichever way the phone is held: held upright, the page
// itself is turned a quarter to the right (body.turned in style.css), so it is right as soon as the phone is
// turned in the hand, also where the phone's own rotation is locked. The map fills the screen; the tools are a
// short rail under the left thumb. What fingers do on the map is in app.js.

const asked = new URLSearchParams(location.search).get("phone"); // ?phone=1 and ?phone=0, to try it elsewhere
const coarse = matchMedia("(pointer: coarse)");

/** on: lay the page out for a phone. turned: the page is turned because the phone is upright. */
export const phone = { on: false, turned: false };

/** Look again at what the page is on. @returns whether anything changed. */
export function lookAtPhone() {
  const on = asked ? asked !== "0" : coarse.matches && Math.min(screen.width, screen.height) < 600;
  const turned = on && innerHeight > innerWidth;
  if (on === phone.on && turned === phone.turned) return false;
  phone.on = on; phone.turned = turned;
  document.body.classList.toggle("phone", on);
  document.body.classList.toggle("turned", turned);
  return true;
}

/** Where in an element an event was, in the element's own pixels, whichever way the page is turned. */
export function within(el, e) {
  const r = el.getBoundingClientRect();
  return phone.turned ? [e.clientY - r.top, r.right - e.clientX] : [e.clientX - r.left, e.clientY - r.top];
}

/**
 * The rail of tools: one button for each of the groups, showing the tool last used out of it. A tap takes that
 * tool and opens the group beside it; a tap on the tool in hand puts it down again.
 * groups: [name, [tool ids]]; about(id): { icon, label, cost }.
 */
export function toolRail(el, groups, about, pick, hand) {
  const fly = document.createElement("div"), entries = [];
  fly.className = "fly"; fly.hidden = true;
  let current = hand, open = null;
  const picture = (id) => {
    const a = about(id);
    if (!a.icon) { const s = document.createElement("span"); s.textContent = "✋"; return s; }
    const im = document.createElement("img"); im.src = `img/tool_${a.icon}.png`; im.alt = a.label; im.draggable = false;
    return im;
  };
  const close = () => { open = null; fly.hidden = true; };
  function show(entry) {
    open = entry;
    fly.textContent = "";
    for (const id of entry.ids) {
      const b = document.createElement("button"), a = about(id), name = document.createElement("b"), cost = document.createElement("small");
      name.textContent = a.label; cost.textContent = a.cost ? "$" + a.cost.toLocaleString("en-US") : "";
      b.dataset.tool = id; b.classList.toggle("on", id === current);
      b.append(picture(id), name, cost);
      b.addEventListener("click", () => { pick(id); close(); });
      fly.append(b);
    }
    fly.hidden = false;
    fly.style.top = Math.max(0, Math.min(el.clientHeight - fly.offsetHeight, entry.b.offsetTop + entry.b.offsetHeight / 2 - fly.offsetHeight / 2)) + "px";
  }
  for (const [name, ids] of groups) {
    const b = document.createElement("button"), entry = { ids, last: ids[0], b };
    b.setAttribute("aria-label", name); b.dataset.group = name;
    if (ids.length > 1) b.className = "more";
    b.append(picture(ids[0]));
    b.addEventListener("click", () => {
      const was = open;
      close();
      if (ids.includes(current) && current !== hand) { if (was === entry || ids.length === 1) pick(hand); else show(entry); return; }
      pick(entry.last);
      if (ids.length > 1) show(entry);
    });
    entries.push(entry);
    el.append(b);
  }
  el.append(fly);
  return {
    close,
    /** The tool in hand is now this one, however it was picked. */
    sync(id) {
      current = id;
      for (const x of entries) {
        const mine = x.ids.includes(id);
        x.b.classList.toggle("on", mine);
        if (mine && x.last !== id) { x.last = id; x.b.firstChild.replaceWith(picture(id)); }
      }
    },
  };
}

/** The whole screen, sideways, where the browser has that (an iPhone has it from its home screen only). */
export function fullScreenButton(b) {
  const root = document.documentElement, ask = root.requestFullscreen || root.webkitRequestFullscreen;
  b.hidden = !ask || !(document.fullscreenEnabled ?? document.webkitFullscreenEnabled);
  b.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
      await ask.call(root, { navigationUI: "hide" });
      await screen.orientation.lock("landscape");
    } catch { /* not here: the page is sideways anyway */ }
  });
}

/** On a phone a field is asked for in a box of the phone's own: its keyboard would cover a sideways page. */
export function askInstead(input, title, done) {
  input.addEventListener("pointerdown", (e) => { if (phone.on) e.preventDefault(); });
  input.addEventListener("focus", () => { if (phone.on) input.blur(); });
  input.addEventListener("click", () => {
    if (!phone.on || input.disabled) return;
    const v = prompt(title, input.value);
    if (v === null) return;
    input.value = v.slice(0, input.maxLength > 0 ? input.maxLength : undefined);
    done(input);
  });
}
