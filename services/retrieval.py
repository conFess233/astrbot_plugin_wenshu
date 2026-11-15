"""检索资料去重与摘录；保留完整 JSON，避免按字符截断破坏结构。"""

import json
import re
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit


def source_key(url):
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().removeprefix("www.")
    if parsed.scheme not in ("http", "https") or not host:
        return ""
    path = unquote(parsed.path).rstrip("/")
    if host in ("baike.baidu.com", "wapbaike.baidu.com"):
        item = re.search(r"/item/(?:.*/)?(\d+)$", path)
        if item:
            return "baike.baidu.com/item/" + item[1]
    query = urlencode(
        sorted(
            (k, v)
            for k, v in parse_qsl(parsed.query)
            if not k.lower().startswith("utm_")
        )
    )
    return host + path + ("?" + query if query else "")


def excerpt(text, query="", maximum=1200):
    if not isinstance(text, str):
        return ""
    text = text.strip()
    if len(text) <= maximum:
        return text
    terms = re.findall(r"[a-zA-Z0-9]{2,}|[\u4e00-\u9fff]{2,}", query.lower())
    paragraphs = [p.strip() for p in text.splitlines() if p.strip()]
    ranked = sorted(
        range(len(paragraphs)),
        key=lambda i: -sum(t in paragraphs[i].lower() for t in terms),
    )
    selected = []
    remaining = maximum
    for i in ranked:
        value = paragraphs[i][: min(remaining, 600)]
        if value:
            selected.append((i, value))
            remaining -= len(value) + 1
        if remaining <= 0:
            break
    return "\n".join(value for _, value in sorted(selected))[:maximum]


def compact_results(rows, query=""):
    unique = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("url"), str):
            continue
        key = source_key(row["url"])
        if not key:
            continue
        summary = row.get("summary") or row.get("snippet") or row.get("content") or ""
        item = {
            "title": str(row.get("title") or "")[:300],
            "url": row["url"][:8192],
            "snippet": excerpt(summary, query),
        }
        if key not in unique:
            unique[key] = item
    result = list(unique.values())[:6]
    while result and len(json.dumps({"results": result}, ensure_ascii=False)) > 12000:
        result.pop()
    return {"results": result}


def page_excerpt(value, query):
    try:
        data = json.loads(value)
    except (ValueError, TypeError):
        return excerpt(value, query, 2500)
    if isinstance(data, dict):
        if isinstance(data.get("content"), str):
            return excerpt(data["content"], query, 2500)
        rows = data.get("results", [])
        if rows and isinstance(rows[0], dict):
            return excerpt(
                rows[0].get("raw_content") or rows[0].get("content") or "", query, 2500
            )
    return excerpt(value, query, 2500)
