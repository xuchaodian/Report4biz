#!/usr/bin/env python3
"""
heatmap_compose.py —— 把美团热力截屏工具输出的网格 PNG 拼成一张整城 WebP（v1.13.544）

用法：
    python3 heatmap_compose.py plan.json

plan.json 结构（由 import-heatmap.mjs 生成）：
    {
      "baseDir": "工具输出目录",
      "tiles": [{"file": "常州市中心.png", "col": 1, "row": 2}, ...],
      "viewport": {"width": 1744, "height": 891},
      "margin": 6,              # 拖动一屏 = 宽/高 − 2×margin（相邻两屏重叠 2×margin 像素）
      "cols": 3, "rows": 5,
      "out": "/tmp/xxx/composite.webp",
      "max_side": 4096,
      "quality": 0.9
    }

行为：
  · 画布尺寸 = W + (cols-1)*(W-2M) × H + (rows-1)*(H-2M)（原生像素）
  · 每张按 col*stepX, row*stepY 贴上（后贴的覆盖重叠带，接缝无空行）
  · 长边 > max_side 时等比缩到 max_side
  · 输出 WebP（q=0.9，保留热力渐变观感）
  · 最后一行打印 JSON：{"ok":true,"width":..,"height":..,"nativeWidth":..,"nativeHeight":..,"bytes":..}
    失败打印 {"ok":false,"error":"..."} 并以非零退出
"""
import json
import os
import sys


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "缺少 plan.json 参数"}))
        return 2
    try:
        with open(sys.argv[1], encoding="utf-8") as f:
            plan = json.load(f)
        from PIL import Image
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"读取计划或导入 Pillow 失败: {e}"}))
        return 2

    try:
        vp = plan["viewport"]
        W, H = int(vp["width"]), int(vp["height"])
        margin = int(plan.get("margin", 6))
        cols, rows = int(plan["cols"]), int(plan["rows"])
        base_dir = plan["baseDir"]
        tiles = plan["tiles"]
        if W <= 0 or H <= 0 or cols < 1 or rows < 1 or margin < 0 or margin * 2 >= min(W, H):
            raise ValueError("视口/网格参数不合法")
        if len(tiles) != cols * rows:
            raise ValueError(f"tile 数量 {len(tiles)} != cols×rows {cols * rows}")

        step_x, step_y = W - 2 * margin, H - 2 * margin
        canvas_w, canvas_h = W + (cols - 1) * step_x, H + (rows - 1) * step_y
        canvas = Image.new("RGB", (canvas_w, canvas_h), (0, 0, 0))

        seen = set()
        for t in tiles:
            col, row = int(t["col"]), int(t["row"])
            if not (0 <= col < cols and 0 <= row < rows):
                raise ValueError(f"tile 行列越界: col={col} row={row}")
            if (col, row) in seen:
                raise ValueError(f"tile 网格重复: col={col} row={row}")
            seen.add((col, row))
            fp = os.path.join(base_dir, t["file"])
            if not os.path.exists(fp):
                raise ValueError(f"缺少截图文件: {t['file']}")
            im = Image.open(fp)
            if im.mode != "RGB":
                im = im.convert("RGB")
            if im.size != (W, H):
                raise ValueError(f"截图尺寸不一致: {t['file']} {im.size} != {(W, H)}")
            canvas.paste(im, (col * step_x, row * step_y))
        if len(seen) != cols * rows:
            raise ValueError("网格未铺满")

        native_w, native_h = canvas.size
        max_side = int(plan.get("max_side", 4096))
        if max_side > 0 and max(native_w, native_h) > max_side:
            scale = max_side / float(max(native_w, native_h))
            out_w, out_h = max(1, round(native_w * scale)), max(1, round(native_h * scale))
            canvas = canvas.resize((out_w, out_h), Image.LANCZOS)
        else:
            out_w, out_h = native_w, native_h

        out = plan["out"]
        os.makedirs(os.path.dirname(os.path.abspath(out)) or ".", exist_ok=True)
        canvas.save(out, "WEBP", quality=float(plan.get("quality", 0.9)), method=4)
        size = os.path.getsize(out)
        print(json.dumps({
            "ok": True, "out": out, "width": out_w, "height": out_h,
            "nativeWidth": native_w, "nativeHeight": native_h, "bytes": size
        }, ensure_ascii=False))
        return 0
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
