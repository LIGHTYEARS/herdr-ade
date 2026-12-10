"""Resolve ADE layouts from installed layouts, preserving local panel customizations."""
import copy
import json
from pathlib import Path
import shutil

LAYOUT = "herdr-ade"
OMARCHY = "herdr-ade-omarchy"
WALLPAPER = Path("backgrounds/ade-quattro-frosted.webp")
OMARCHY_PREVIEW = Path("layouts/herdr-ade-omarchy.png")


def _node(tree, identifier):
    if tree.get("id") == identifier:
        return tree
    for child in tree.get("children", []):
        found = _node(child, identifier)
        if found is not None:
            return found


def _number_navigation(tree):
    for identifier, stock in (("spaces", "sheet-side"), ("tabs", "sheet-tabs")):
        block = _node(tree, identifier)
        content = block.get("content", {}) if block else {}
        if content.get("mod") == stock:
            content["mod"] = "ade-" + stock
    return tree


def _ade_layout(tree):
    stack = _node(tree, "panel-body")
    status = _node(tree, "work-bottom")
    if stack is None or status is None:
        raise SystemExit("Unsupported Herdr App main layout")
    stack["children"].append({"id": "ade-inbox", "type": "block", "content": {"mod": "ade-dock"}})
    status.update({"type": "block", "size": {"px": 31}, "content": {
        "mod": "ade-dock", "props": {"part": "status"},
    }})
    status.pop("children", None)
    tree.pop("preview", None)
    tree["options"]["sidebar_button"]["default"] = "hide"
    tree["options"]["pane_gaps"]["default"] = "4"
    return tree


def _omarchy_layout(base):
    tree = copy.deepcopy(base)
    tree.update({
        "theme": OMARCHY,
        "background": {"image": str(WALLPAPER), "fit": "cover"},
        "gap": 10,
        "padding": 10,
        "terminal_padding": [10, 12],
    })
    tree["options"].pop("pane_gaps", None)

    def tile(identifier):
        block = _node(tree, identifier)
        block.update(background="chrome", border={"width": 1, "color": "border"})
        block.pop("corners", None)
        block.pop("radius", None)

    sidebar = _node(tree, "sidebar")
    sidebar["gap"] = 8
    sidebar.pop("background", None)
    _node(tree, "sidebar-lists").update(gap=8, resizable=True)
    for identifier in ("sidebar-top", "spaces", "agents", "sidebar-footer", "tabs", "work-bottom"):
        tile(identifier)

    work = _node(tree, "work")
    work["gap"] = 8
    body = _node(tree, "work-body")
    sheet = _node(tree, "sheet")
    body["children"] = [sheet]
    sheet.pop("background", None)
    sheet.pop("corners", None)
    sheet.pop("divider", None)
    sheet["gap"] = 8
    tile("panel")
    main = _node(tree, "main")
    main.pop("background", None)
    main["content"]["pane"].update(
        gap=8, radius=0, lone=True, focus_lone=True,
        border={"width": 1, "color": "border"},
        focus={"width": 1, "color": "accent"},
    )
    return tree


def _desktop_chrome(tree):
    """Move the shared toolbar above both columns, including on existing installs."""
    # Fit the compact tab row and its two one-pixel borders.
    tabs = _node(tree, "tabs")
    if tabs["content"].get("mod") in {"sheet-tabs", "ade-sheet-tabs"} and tabs.get("size") in ({"px": 46}, {"px": 37}):
        tabs["size"] = {"px": 32}
    tabs["content"].setdefault("props", {})["numberColumns"] = True
    sidebar = _node(tree, "sidebar")
    lists = _node(sidebar, "sidebar-lists")
    agents = _node(lists, "agents")
    summary = _node(lists, "ade-agents-summary")
    if summary is None:
        summary = {
            "id": "ade-agents-summary", "type": "block", "size": {"px": 32}, "min": 32, "max": 32,
            "background": "chrome", "content": {"mod": "ade-sheet-side", "props": {"part": "agentSummary"}},
        }
        lists["children"].insert(lists["children"].index(agents), summary)
        agents["hidden"] = True
        agents["content"].update(mod="ade-sheet-side", props={"part": "agents", "externalHeading": True})
    if agents and "border" in agents:
        summary.setdefault("border", copy.deepcopy(agents["border"]))
    spaces = _node(sidebar, "spaces")
    spaces["content"].setdefault("props", {})["shortcutBadges"] = True
    tree["options"].pop("space_marks", None)
    background = tree.get("background")
    if isinstance(background, dict) and background.get("image") in {
        "backgrounds/ade-omarchy.webp", "backgrounds/ade-sunset-lake.webp", "backgrounds/ade-quattro.jpg",
    }:
        background["image"] = str(WALLPAPER)
    # Herdr toggles this spacer together with the sidebar, from both toolbars.
    if not _node(tree, "sheet-left-margin"):
        _node(tree, "work-body")["children"].insert(0, {
            "id": "sheet-left-margin", "type": "row", "size": {"px": 8},
            "hidden": True, "children": [],
        })
    if _node(tree, "omarchy-toolbar"):
        return

    controls = _node(sidebar, "sidebar-top")
    sidebar["children"] = [item for item in sidebar["children"]
                           if item["id"] not in {"sidebar-top", "omarchy-wallpaper"}]
    controls.update(size={"px": 150}, content={"mod": "ade-sheet-side", "props": {"part": "tools"}})
    controls.pop("border", None)
    work = _node(tree, "work")
    status = _node(work, "work-bottom")
    work["children"].remove(status)
    status.pop("size", None)
    status.pop("border", None)
    status["content"]["props"]["part"] = "toolbar"
    status["window_drag"] = True
    toolbar = {"id": "omarchy-toolbar", "type": "row", "size": {"px": 36},
               "background": "chrome", "children": [controls, status]}
    body = {"id": "omarchy-desktop", "type": "row", "gap": tree.get("gap", 10),
            "padding": tree.get("padding", 10), "children": tree["children"]}
    tree.update(type="column", padding=0, gap=0, children=[toolbar, body])


def stage_layouts(app, stage, assets):
    """Stage the two layouts and any artwork they need, ready for installation."""
    def load(path):
        return json.loads(path.read_text(encoding="utf-8"))

    base = app / "layouts" / (LAYOUT + ".json")
    ade = load(base) if base.exists() else _ade_layout(load(app / "layouts/main.json"))
    themed = app / "layouts" / (OMARCHY + ".json")
    omarchy = load(themed) if themed.exists() else _omarchy_layout(ade)
    _desktop_chrome(omarchy)
    # Draw only navigation surfaces over the softened wallpaper. Text, selection
    # highlights and the terminal retain their own opaque drawing layers.
    if isinstance(omarchy.get("background"), dict) and omarchy["background"].get("image") == str(WALLPAPER):
        for identifier in ("spaces", "ade-agents-summary", "agents", "sidebar-footer", "tabs"):
            block = _node(omarchy, identifier)
            if block and block.get("background") == "chrome":
                block["background"] = "#161720e3"
    for identifier, stock, themed_mod in (("changes", "changes", "omarchy-changes"),
                                          ("files", "files", "omarchy-files"),
                                          ("sidebar-footer", "sheet-side", "ade-sheet-side")):
        block = _node(omarchy, identifier)
        if block and block.get("content", {}).get("mod") == stock:
            block["content"]["mod"] = themed_mod
    for option, stock in (("terminal_menu", "menu"), ("toast", "toast")):
        if omarchy.get(option, stock) == stock:
            omarchy[option] = "omarchy-" + stock
    # Herdr replaces the pane border on focus. Migrate the old 1/2 px pair.
    pane = (_node(omarchy, "main") or {}).get("content", {}).get("pane", {})
    header = pane.get("header", {}).get("content", {})
    if header.get("mod") == "sheet-pane":
        header["mod"] = "omarchy-sheet-pane"
    if (pane.get("border") == {"width": 1, "color": "border"}
            and pane.get("focus") == {"width": 2, "color": "accent"}):
        pane["focus"]["width"] = 1
    # Compact the shipped spacing on both new and existing layouts. Keep custom values.
    desktop = _node(omarchy, "omarchy-desktop")
    for prop in ("padding", "gap"):
        if desktop.get(prop) == 10:
            desktop[prop] = 6
    for identifier in ("work", "sheet", "sidebar", "sidebar-lists"):
        node = _node(omarchy, identifier)
        if node.get("gap") == 8:
            node["gap"] = 5
    omarchy["preview"] = str(OMARCHY_PREVIEW)
    # Old ADE layouts pinned JetBrains Mono and masked the font in Look settings.
    for key in ("font", "ui_font"):
        if omarchy.get(key) == "JetBrains Mono":
            del omarchy[key]

    (stage / "layouts").mkdir()
    for path, layout in ((base, ade), (themed, omarchy)):
        layout = _number_navigation(layout)
        if not path.exists() or load(path) != layout:
            target = stage / path.relative_to(app)
            target.write_text(json.dumps(layout, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    for name, path in (("quattro-frosted.webp", WALLPAPER), ("LICENSE", WALLPAPER.with_suffix(".LICENSE")),
                       ("theme.json", Path("themes") / (OMARCHY + ".json")), ("preview.png", OMARCHY_PREVIEW)):
        if path == OMARCHY_PREVIEW or not (app / path).exists():
            (stage / path).parent.mkdir(exist_ok=True)
            shutil.copyfile(assets / name, stage / path)
