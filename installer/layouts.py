"""Resolve ADE layouts from installed layouts, preserving local panel customizations."""
import copy
import json
from pathlib import Path
import shutil

LAYOUT = "herdr-ade"
OMARCHY = "herdr-ade-omarchy"
WALLPAPER = Path("backgrounds/ade-omarchy.webp")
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
    sidebar["children"].insert(-1, {
        "id": "omarchy-wallpaper", "type": "row", "size": {"px": 64},
        "background": {"image": str(WALLPAPER), "fit": "cover"},
        "border": {"width": 1, "color": "border"}, "children": [],
    })
    _node(tree, "sidebar-lists").update(gap=8, resizable=True)
    for identifier in ("sidebar-top", "spaces", "agents", "sidebar-footer", "tabs", "work-bottom"):
        tile(identifier)

    work = _node(tree, "work")
    work["gap"] = 8
    bar = _node(tree, "work-bottom")
    work["children"].remove(bar)
    work["children"].insert(0, bar)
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
        focus={"width": 2, "color": "accent"},
    )
    return tree


def stage_layouts(app, stage, assets):
    """Stage the two layouts and any artwork they need, ready for installation."""
    def load(path):
        return json.loads(path.read_text(encoding="utf-8"))

    base = app / "layouts" / (LAYOUT + ".json")
    ade = load(base) if base.exists() else _ade_layout(load(app / "layouts/main.json"))
    themed = app / "layouts" / (OMARCHY + ".json")
    omarchy = load(themed) if themed.exists() else _omarchy_layout(ade)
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

    for name, path in (("omarchy.webp", WALLPAPER), ("LICENSE", WALLPAPER.with_suffix(".LICENSE")),
                       ("theme.json", Path("themes") / (OMARCHY + ".json")), ("preview.png", OMARCHY_PREVIEW)):
        if path == OMARCHY_PREVIEW or not (app / path).exists():
            (stage / path).parent.mkdir(exist_ok=True)
            shutil.copyfile(assets / name, stage / path)
