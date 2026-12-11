// Settings › Machines: saved SSH machines and WSL distros with their status
// (a click on a failed one checks again), on/off, a terminal there, a folder
// to open as a workspace, port forwards (saved ones, detected ports with
// one-click Forward, a port by hand); adding one by target, from
// `~/.ssh/config` or, on Windows, a WSL distro.
//
// Topic `set.machines`; action `set.machines`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { MEDIUM, btn, btnIcon, col, fieldText, hit, ico, row, sectionLabel, tag } from "../lib/kit.js";
import { busy, card, cut, muted, textField, tipButton, toggle } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p } = ctx;
  const s = view.state("set.machines");
  if (!s) return div();
  const act = (op, args) => view.act("set.machines", { op, ...args });
  const group = (title, hint, body, right) =>
    col()
      .gap(6)
      .child(row().child(div().flex_1().child(sectionLabel(title, p))).when(!!right, (d) => d.child(right)))
      .when(!!hint, (d) => d.child(muted(hint, p)))
      .child(body);
  const rows = s.machines.map((m) => machine(view, m, th, act));
  const add = () => act("add", { target: fieldText(view, "m-target"), label: fieldText(view, "m-label") });
  const hosts = s.hosts.map((h, i) =>
    row()
      .gap(10)
      .py(5)
      .child(ico("server", 13, p.fg3))
      .child(two(h.alias, h.line, p))
      .child(h.in_cosmo ? tag(t("machines.in_cosmo"), "ok", p) : btn(`host-add-${i}`, t("machines.add"), "secondary", true, th).on_click(() => act("add_host", { alias: h.alias }))),
  );
  let distros = null;
  if (s.windows) {
    if (!s.distros) distros = busy("wsl", t("machines.listing"));
    else if (s.distros.length === 0) distros = muted(t("machines.no_wsl"), p);
    else
      distros = card(th)
        .px(12)
        .py(4)
        .children(
          s.distros.map((d, i) =>
            row()
              .gap(10)
              .py(5)
              .child(ico("monitor", 13, p.fg3))
              .child(two(d.name, d.info, p))
              .child(d.in_cosmo ? tag(t("machines.in_cosmo"), "ok", p) : btn(`wsl-add-${i}`, t("machines.add"), "secondary", true, th).on_click(() => act("add_wsl", { name: d.name }))),
          ),
        );
  }
  return col()
    .p(24)
    .gap(16)
    .child(div().text_size(13).line_height("19px").text_color(p.fg2).whitespace_normal().child(t("machines.intro")))
    .child(group(t("machines.saved"), null, rows.length ? card(th).px(12).py(4).children(rows) : muted(t("machines.none"), p), tipButton("m-reload", "refresh-cw", t("machines.refresh"), 28, 16, p, () => act("reload"))))
    .child(
      group(
        t("machines.add_title"),
        t("machines.add_hint"),
        row()
          .gap(8)
          .child(textField(view, "m-target", { value: "", rev: s.add_rev, placeholder: t("machines.target_placeholder"), onEnter: () => add() }))
          .child(textField(view, "m-label", { value: "", rev: s.add_rev, placeholder: t("machines.label_placeholder"), onEnter: () => add() }, 160))
          .child(btnIcon("m-add", "plus", t("machines.add"), "primary", false, th).on_click(() => add())),
      ),
    )
    .child(group(t("machines.from_config"), null, hosts.length ? card(th).px(12).py(4).children(hosts) : muted(t("machines.no_hosts"), p)))
    .when(!!distros, (d) => d.child(group(t("machines.wsl"), t("machines.wsl_hint"), distros)));
}

/** A name and a line under it (cut, with its hover label). */
function two(name, line, p) {
  return col()
    .flex_1()
    .min_w_0()
    .child(div().truncate().text_size(13).text_color(p.fg).child(name))
    .child(row().child(cut(line, div().text_size(11.5).text_color(p.fg3))));
}

function machine(view, m, th, act) {
  const p = th.colors;
  const ix = m.ix;
  const id = m.id;
  const badge = m.status ? hit(`m-status-${ix}`).cursor_pointer().on_click(() => act("check", { id })).child(tag(m.status.text, m.status.tone, p)) : null;
  const head = row()
    .gap(10)
    .child(ico(m.wsl ? "monitor" : "server", 15, m.enabled ? p.accent : p.fg3))
    .child(
      col()
        .flex_1()
        .min_w_0()
        .child(
          row()
            .gap(8)
            .child(div().flex_shrink(1).min_w_0().truncate().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(m.label))
            .when(!!badge, (d) => d.child(badge)),
        )
        .child(row().child(cut(m.describe, div().text_size(12).text_color(p.fg3)))),
    )
    .child(toggle(`m-on-${ix}`, m.enabled, th, () => act("toggle", { id })))
    .child(tipButton(`m-check-${ix}`, "refresh-cw", t("machines.check"), 28, 16, p, () => act("check", { id })))
    .child(tipButton(`m-term-${ix}`, "square-terminal", t("machines.terminal"), 28, 16, p, () => act("terminal", { id })))
    .when(!m.wsl, (d) => d.child(tipButton(`m-ports-${ix}`, "arrow-right-left", t("machines.ports"), 28, 16, p, () => act("ports", { id }))))
    .child(tipButton(`m-rm-${ix}`, "trash", t("common.remove"), 28, 16, p, () => act("remove", { id })));
  return col()
    .gap(6)
    .py(8)
    .child(head)
    .when(!!m.detail, (d) => d.child(div().pl(25).text_size(11.5).line_height("16px").text_color(p.st_err).whitespace_normal().child(m.detail)))
    .when(m.enabled, (d) =>
      d.child(
        row()
          .gap(8)
          .pl(25)
          .child(textField(view, `m-folder-${id}`, { placeholder: m.folder_hint, onEnter: (path) => act("open", { id, path }) }))
          .child(btnIcon(`m-open-${ix}`, "folder-open", t("machines.open_folder"), "secondary", true, th).on_click(() => act("open", { id, path: fieldText(view, `m-folder-${id}`) }))),
      ),
    )
    .when(!!m.ports, (d) => d.child(ports(view, m, th, act)));
}

/** A machine's port forwards: saved, by hand, detected. */
function ports(view, m, th, act) {
  const p = th.colors;
  const ix = m.ix;
  const id = m.id;
  const pp = m.ports;
  const saved = pp.saved.map((f, j) => {
    const k = ix * 100 + j;
    return row()
      .gap(8)
      .py(4)
      .child(ico("arrow-right-left", 13, p.fg3))
      .child(div().flex_none().font_family(th.fonts.mono).text_size(12).text_color(p.fg).child(f.text))
      .child(div().flex_shrink(1).min_w_0().overflow_hidden().child(tag(f.state, f.tone, p)))
      .child(div().flex_1())
      .when(f.on, (d) => d.child(tipButton(`fwd-open-${k}`, "globe", t("machines.fwd_open"), 28, 16, p, () => act("fwd_open", { local: f.local }))))
      .child(btn(`fwd-toggle-${k}`, f.on ? t("machines.fwd_stop") : t("machines.fwd_start"), "ghost", true, th).on_click(() => act("fwd_toggle", { id, local: f.local, remote: f.remote, on: f.on })))
      .child(tipButton(`fwd-rm-${k}`, "trash", t("common.remove"), 28, 16, p, () => act("fwd_remove", { id, local: f.local })));
  });
  const found = [];
  const det = pp.detected;
  if (det && det.error) found.push(div().text_size(12).line_height("17px").text_color(p.st_err).whitespace_normal().child(det.error));
  else if (det && det.ports.length === 0) found.push(muted(t("machines.no_ports"), p));
  else if (det) {
    det.ports.forEach((port, j) => {
      found.push(
        row()
          .gap(8)
          .py(3)
          .child(div().w(64).flex_none().font_family(th.fonts.mono).text_size(12).text_color(p.fg).child(String(port.port)))
          .child(cut(port.address, div().text_size(12).text_color(p.fg3)))
          .child(port.forwarded ? tag(t("machines.fwd_saved"), "ok", p) : btn(`port-fwd-${ix * 1000 + j}`, t("machines.forward"), "secondary", true, th).on_click(() => act("forward", { id, port: port.port }))),
      );
    });
  }
  return col()
    .gap(6)
    .pl(24)
    .pt(4)
    .child(muted(t("machines.ports_hint"), p))
    .children(saved)
    .child(
      row()
        .gap(8)
        .child(textField(view, `m-port-${id}`, { placeholder: t("machines.remote_port"), onEnter: (port) => act("manual_forward", { id, port }) }, 120))
        .child(btn(`port-manual-${ix}`, t("machines.forward"), "secondary", true, th).on_click(() => act("manual_forward", { id, port: fieldText(view, `m-port-${id}`) })))
        .child(div().flex_1())
        .when(pp.loading, (d) => d.child(busy(`detect-${ix}`, t("machines.detecting"))))
        .child(btnIcon(`port-detect-${ix}`, "scan", t("machines.detect"), "ghost", true, th).on_click(() => act("detect", { id }))),
    )
    .children(found);
}
