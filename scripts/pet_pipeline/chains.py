#!/usr/bin/env python3
"""chains.py — 每只宠物的 8 级命名进化链生成（task-15 核心要求）。

规则：
- 每系列一个叙事模板（蛋/萌芽 → 小X → X战士/勇士 → … → 终极形态）。
- 旗舰/特色宠物用 OVERRIDES 手撰（更讲究叙事）。
- 链名要求：孩子叫得出口、有叙事感、每级可见升级。
"""

# 模板占位 {t} = 主题词（由名字派生）
SERIES_TEMPLATES = {
    "蛋仔星球": ["{t}蛋", "{t}萌芽", "小{t}", "{t}战士", "星光{t}", "{t}蛋蛋长", "宇宙{t}", "{t}星球神"],
    "光之巨人": ["{t}胶囊", "{t}光之种", "光之少年·{t}", "光之战士·{t}", "光之巨人·{t}", "超级光之巨人·{t}", "极限光之巨人·{t}", "光之主宰·{t}"],
    "恐龙战队": ["{t}蛋", "{t}幼崽", "小{t}", "{t}勇士", "{t}", "{t}长老", "{t}之王", "{f}"],
    "萌兽系":   ["{t}蛋", "{t}崽", "小{t}", "{t}勇士", "大{t}", "{t}大王", "{t}神兽", "{f}"],
    "国潮神兽": ["{t}神蛋", "{t}神婴", "小{t}", "{t}灵", "大{t}", "{t}祥瑞", "{t}神兽", "天衍·{t}"],
    "仙子魔法": ["{t}之种", "{t}芽灵", "小{t}", "{t}仙子", "{t}星仙子", "{t}仙女王", "{t}魔法女神", "{f}"],
    "节日限定": ["{t}福蛋", "{t}福崽", "小{t}", "{t}精灵", "大{t}", "{t}祥瑞", "{t}祝福灵", "福神·{t}"],
}

# 每只宠物的主题词（派生自名字，显式给出最稳）
THEMES = {
    "dazi-mochi": "软软", "dazi-bingfeng": "冰冰", "dazi-huoshan": "火火", "dazi-cainbow": "彩虹",
    "dazi-xingxing": "星星", "dazi-qingji": "薄荷", "dazi-ningmeng": "柠檬", "dazi-paopao": "泡泡",
    "dazi-yaotang": "莓莓", "dazi-haishen": "海洋", "dazi-jinxing": "金星", "dazi-yinyue": "音符",
    "guang-huoxing": "火星", "guang-suixing": "彗星", "guang-ying": "极光", "guang-xingguang": "光子",
    "guang-xinghe": "银河", "guang-liangzi": "量子", "guang-xingyun": "星云", "guang-yinying": "日蚀",
    "guang-chaohao": "超新星", "guang-jixie": "机甲", "guang-leijun": "雷骏", "guang-cailong": "彩珑",
    "long-baolong": "暴龙", "long-sanjiao": "三角龙", "long-yanchi": "翼龙", "long-jiajia": "甲龙",
    "long-changjing": "长颈龙", "long-ji": "棘龙", "long-zuichuan": "冠龙", "long-xiaotong": "小遁龙",
    "long-erjiao": "双角龙", "long-jian": "剑龙", "long-cui": "小掠龙", "long-lie": "窃蛋龙",
    "kabi": "卡比", "huansong": "浣熊", "tuntun": "豚豚", "shutai": "水獭", "songshu": "松鼠",
    "cidi": "刺猬", "rongyan": "蝾螈", "huyong": "狐獴", "kaola": "考拉", "pengqie": "企鹅",
    "biandelong": "变色龙", "shulan": "树懒", "yangtuo": "羊驼", "yaya": "鸭鸭", "longmao": "龙猫",
    "haima": "海马", "shuimu": "水母", "huolieniao": "火烈鸟", "kongque": "孔雀", "maotouying": "猫头鹰",
    "haiyun": "海豚", "beijihu": "北极狐", "xuebao": "雪豹", "gungun": "滚滚", "xiaozhu": "小竹熊", "xiaomian": "小绵羊",
    "jinkan": "金蟾", "longma": "龙马", "bifang": "毕方", "chongming": "重明鸟", "tingshe": "腾蛇",
    "xiezhi": "獬豸", "nianshou": "年兽", "baize": "白泽", "jiuselulu": "九色鹿", "xuanwu": "玄武",
    "yinglong": "应龙", "qilin": "麒麟", "fenghuang": "凤凰", "nezha": "哪吒", "jinku": "金乌",
    "mogu": "蘑菇", "paopaolong": "泡泡龙", "xingxingyu": "星星鱼", "xiaoyling": "小幽灵", "huaxianzi": "花仙子",
    "yunyang": "云羊", "caihongshuimu": "彩虹水母", "jiguang": "极光", "tangguolu": "糖果鹿",
    "xinglong": "星龙", "jiuweihu": "九尾狐", "yunzhong": "云鲸", "tianyuanhe": "天河流",
    "yuexiongmeng": "月熊", "xingjiuxue": "星降雪",
    "xiaowushi": "舞狮", "yutu": "玉兔", "huadengtutu": "花灯兔", "xiaolongzhou": "龙舟",
    "lingdangtu": "铃铛兔", "jinli": "锦鲤", "muma": "花猫", "tangshou": "糖果兽",
    # 上游 26 只
    "west-highland": "西高地", "bichon": "比熊", "border-collie": "边牧", "shiba": "柴犬",
    "golden-retriever": "金毛", "samoyed": "萨摩耶", "husky": "哈士奇", "tabby-cat": "虎斑猫",
    "persian-cat": "波斯猫", "ragdoll-cat": "布偶猫", "orange-cat": "橘猫", "lop-rabbit": "垂耳兔",
    "angora-rabbit": "安哥拉兔", "hamster": "仓鼠", "winter-hamster": "银狐仓鼠", "call-duck": "柯尔鸭",
    "alpaca": "羊驼", "red-panda": "小熊猫", "corgi": "柯基",
    "white-tiger": "白虎", "unicorn": "独角兽", "azure-dragon": "青龙", "vermilion-bird": "朱雀",
    "succulent-spirit": "多肉", "pixiu": "貔貅", "suanni": "狻猊",
}

# 最终形态词（恐龙/萌兽/仙子模板第 8 级的 {f} 占位）
FINALS = {
    "long-baolong": "暴君祖龙", "long-sanjiao": "角冠先祖", "long-yanchi": "苍穹之翼",
    "long-jiajia": "磐甲祖龙", "long-changjing": "云巅祖龙", "long-ji": "沙暴祖龙",
    "long-zuichuan": "天籁祖龙", "long-xiaotong": "疾风祖龙", "long-erjiao": "双角祖龙",
    "long-jian": "棘冠祖龙", "long-cui": "羽影祖龙", "long-lie": "金卵祖龙",
    "kabi": "稳如泰山", "huansong": "面罩先祖", "tuntun": "咕噜之祖", "shutai": "数数之祖",
    "songshu": "松果之祖", "cidi": "勇气之祖", "rongyan": "原谅之祖", "huyong": "站直之祖",
    "kaola": "抱抱之祖", "pengqie": "摇摆之祖", "biandelong": "变色之祖", "shulan": "慢生活之祖",
    "yangtuo": "棉花糖之祖", "yaya": "嘎嘎之祖", "longmao": "柔软之祖", "haima": "肚皮之祖",
    "shuimu": "漂浮之祖", "huolieniao": "平衡之祖", "kongque": "舞台之祖", "maotouying": "智慧之祖",
    "haiyun": "跳跃之祖", "beijihu": "雪地之祖", "xuebao": "雪山之祖", "gungun": "滚滚天尊",
    "xiaozhu": "蜜罐之祖", "xiaomian": "卷卷之祖",
    "mogu": "森林女神", "paopaolong": "泡泡女神", "xingxingyu": "鱼缸女神", "xiaoyling": "温柔女神",
    "huaxianzi": "花园女神", "yunyang": "棉花糖女神", "caihongshuimu": "彩虹女神", "jiguang": "夜空女神",
    "tangguolu": "甜蜜女神", "xinglong": "银河女神", "jiuweihu": "月影女神", "yunzhong": "云海女神",
    "tianyuanhe": "星河女神", "yuexiongmeng": "月光女神", "xingjiuxue": "冬日女神",
    "west-highland": "卷毛之祖", "bichon": "棉花糖之祖", "border-collie": "智商之祖", "shiba": "微笑之祖",
    "golden-retriever": "接球之祖", "samoyed": "暖暖之祖", "husky": "拆家之祖", "tabby-cat": "瞌睡之祖",
    "persian-cat": "贵族之祖", "ragdoll-cat": "软软之祖", "orange-cat": "干饭之祖", "lop-rabbit": "垂耳之祖",
    "angora-rabbit": "围巾之祖", "hamster": "腮帮之祖", "winter-hamster": "雪绒之祖", "call-duck": "嘎嘎之祖",
    "alpaca": "温柔之祖", "red-panda": "卷尾之祖", "corgi": "飞饼之祖",
    "unicorn": "彩虹女神", "succulent-spirit": "多肉女神",
}

# 手撰旗舰进化链（覆盖模板）
OVERRIDES = {
    "gungun": ["竹笋蛋", "熊猫崽", "小滚滚", "滚滚勇士", "大滚滚", "竹林大王", "熊猫神兽", "滚滚天尊"],
    "long-baolong": ["火球蛋", "暴龙幼崽", "小暴龙", "暴龙勇士", "暴龙", "暴龙战将", "暴龙之王", "暴君祖龙"],
    "qilin": ["瑞云蛋", "麒麟神婴", "小麒麟", "麒麟灵", "大麒麟", "麒麟祥瑞", "麒麟神兽", "天衍·麒麟"],
    "nianshou": ["福炮蛋", "年兽神婴", "小年", "年灵", "大年", "年祥瑞", "年兽神兽", "天衍·年兽"],
    "baize": ["智慧蛋", "白泽神婴", "小白泽", "白泽灵", "大白泽", "白泽祥瑞", "白泽神兽", "天衍·白泽"],
    "jiuselulu": ["壁画蛋", "九色鹿神婴", "小九色鹿", "九色鹿灵", "大九色鹿", "九色祥瑞", "九色鹿神兽", "天衍·九色鹿"],
    "xuanwu": ["山岳蛋", "玄武神婴", "小玄武", "玄武灵", "大玄武", "玄武祥瑞", "玄武神兽", "天衍·玄武"],
    "yinglong": ["雨云蛋", "应龙神婴", "小应龙", "应龙灵", "大应龙", "应龙祥瑞", "应龙神兽", "天衍·应龙"],
    "fenghuang": ["日羽蛋", "凤凰神婴", "小凤凰", "凤凰灵", "大凤凰", "凤凰祥瑞", "凤凰神兽", "天衍·凤凰"],
    "nezha": ["风火蛋", "哪吒神婴", "小哪吒", "哪吒灵", "哪吒", "哪吒祥瑞", "哪吒神将", "天王·哪吒"],
    "jinku": ["金乌蛋", "金乌神婴", "小金乌", "金乌灵", "大金乌", "金乌祥瑞", "金乌神鸟", "天衍·金乌"],
    "guang-chaohao": ["超新星胶囊", "超新星光之种", "光之少年·超新星", "光之战士·超新星", "光之巨人·超新星", "超级光之巨人·超新星", "极限光之巨人·超新星", "光之主宰·超新星"],
    "xinglong": ["流星之种", "星龙芽灵", "小星龙", "星龙仙子", "星龙星仙子", "星龙仙女王", "星龙魔法女神", "银河女神·星龙"],
    "jiuweihu": ["月影之种", "九尾芽灵", "小九尾", "九尾仙子", "九尾星仙子", "九尾仙女王", "九尾魔法女神", "月影女神·九尾狐"],
    "yunzhong": ["云雾之种", "云鲸芽灵", "小云鲸", "云鲸仙子", "云鲸星仙子", "云鲸仙女王", "云鲸魔法女神", "云海女神·云鲸"],
    "xiaowushi": ["福炮蛋", "福崽", "小舞狮", "舞狮灵", "大舞狮", "舞狮祥瑞", "舞狮祝福灵", "福神·舞狮"],
    "yutu": ["月饼蛋", "福崽", "小玉兔", "玉兔精灵", "大玉兔", "玉兔祥瑞", "玉兔祝福灵", "福神·玉兔"],
    "huadengtutu": ["花灯蛋", "福崽", "小花灯兔", "花灯精灵", "大花灯兔", "花灯祥瑞", "花灯祝福灵", "福神·花灯"],
    "xiaolongzhou": ["粽叶蛋", "福崽", "小龙舟", "龙舟精灵", "大龙舟", "龙舟祥瑞", "龙舟祝福灵", "福神·龙舟"],
    "lingdangtu": ["雪铃蛋", "福崽", "小铃铛兔", "铃铛精灵", "大铃铛兔", "铃铛祥瑞", "铃铛祝福灵", "福神·铃铛"],
    "jinli": ["福锦蛋", "福崽", "小锦鲤", "锦鲤精灵", "大锦鲤", "锦鲤祥瑞", "锦鲤祝福灵", "福神·锦鲤"],
    "muma": ["花苞蛋", "福崽", "小花猫", "花猫精灵", "大花猫", "花猫祥瑞", "花祝福灵", "福神·花猫"],
    "tangshou": ["糖果蛋", "福崽", "小糖果兽", "糖果兽精灵", "大糖果兽", "糖果祥瑞", "糖果祝福灵", "福神·糖果兽"],
    "dazi-jinxing": ["金星蛋", "金星萌芽", "小金星", "金星战士", "闪耀金星", "金星蛋蛋长", "宇宙金星", "金星蛋之神"],
    "dazi-yinyue": ["音符蛋", "音符萌芽", "小音符", "音符战士", "节奏音符", "音符蛋蛋长", "宇宙音符", "音符蛋之神"],
    "dazi-cainbow": ["彩虹蛋", "彩虹萌芽", "小彩虹", "彩虹战士", "棱镜彩虹", "彩虹蛋蛋长", "宇宙彩虹", "彩虹蛋之神"],
    "dazi-xingxing": ["星星蛋", "星星萌芽", "小星星", "星星战士", "流星星星", "星星蛋蛋长", "宇宙星星", "星星蛋之神"],
    "dazi-yaotang": ["莓莓蛋", "莓莓萌芽", "小莓莓", "莓莓战士", "甜甜莓莓", "莓莓蛋蛋长", "宇宙莓莓", "莓莓蛋之神"],
}


def get_chain(pid: str, series: str, name: str):
    """返回 8 级命名进化链。"""
    if pid in OVERRIDES:
        return OVERRIDES[pid]
    t = THEMES.get(pid, name)
    final = FINALS.get(pid, f"{t}之祖" if series in ("恐龙战队", "萌兽系") else f"女神·{t}")
    tmpl = SERIES_TEMPLATES.get(series)
    if not tmpl:
        return [f"{t}蛋", "幼崽", f"小{t}", f"{t}勇士", f"大{t}", f"{t}大王", f"{t}神兽", final]
    return [s.replace("{t}", t).replace("{f}", final) for s in tmpl]


if __name__ == "__main__":
    import json
    seed = json.load(open("seed/new_pets_v2.json", encoding="utf-8"))
    for p in seed[:6]:
        print(p["id"], p["name"], "→", " → ".join(get_chain(p["id"], p["series"], p["name"])))
