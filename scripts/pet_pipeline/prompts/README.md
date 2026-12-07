# 提示词模板使用说明

- `style.txt` — 全局风格块（与上游 PET_IMAGES_GUIDE 的 STYLE 同源，保证跨仓库画风一致）。
  **不可随意改动**；改画风 = 全部重生成。
- `stage-rules.txt` — 8 级进化变体规则。`generate.py` 按级拼接；`{species_color}`
  取 seed 里该宠物的主色描述，`{family_element}` 按族系取。
- 每只宠物的物种描述在 `seed/new_pets.json` 的 `prompt` 字段（英文，含记忆点装饰）。

## 单只宠物完整 prompt 结构（generate.py 内部拼接）

```
基准(Lv5):  "A cute character design sheet of {species}. {style}"
阶段(LvN):  参考图 _reference.png + "{LvN 变体规则, 插入 species/style}"
```

## 负面提示（OpenAI 系后端用）

3D, realistic, photograph, scary, dark, complex background, busy background,
text, watermark, signature, blurry, low quality, different style, inconsistent design,
multiple characters, extra limbs

## 生成参数

- 尺寸 1024×1024（Gemini 固定）→ cutout.py 统一 512×512
- 白底生成 + rembg 抠图（比直接要透明底稳）
- 每级 1 张；质量不过关时最多重抽 2 次（换 seed 随机数）
