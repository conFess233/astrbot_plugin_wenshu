"""旧版宿主的 DeepSeek Search / Fetch 兼容工具。"""

import json

import aiohttp
from astrbot.api import FunctionTool

from ..models.errors import WenshuError


async def request(settings, operation, payload):
    keys = settings.get("websearch_deepseek_key", [])
    key = keys if isinstance(keys, str) else next(iter(keys), "")
    if not isinstance(key, str) or not key.strip():
        raise WenshuError("DeepSeek 搜索未配置 API Key")
    try:
        async with (
            aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=30), trust_env=True
            ) as session,
            session.post(
                f"https://api.deepseek.com/v1/tools/{operation}",
                headers={"Authorization": f"Bearer {key.strip()}"},
                json=payload,
            ) as response,
        ):
            if response.status != 200:
                reasons = {
                    401: "API Key 无效",
                    402: "余额不足",
                    429: "请求过于频繁",
                }
                reason = reasons.get(response.status, "请检查搜索服务状态")
                raise WenshuError(f"DeepSeek 搜索 HTTP {response.status}：{reason}")
            data = await response.json()
    except (TimeoutError, aiohttp.ClientError):
        raise WenshuError("DeepSeek 搜索网络连接失败或超时") from None
    except ValueError:
        raise WenshuError("DeepSeek 搜索返回了无效 JSON") from None
    if not isinstance(data, dict):
        raise WenshuError("DeepSeek 搜索返回格式无效")
    return data


class DeepSeekWebSearchTool(FunctionTool):
    def __init__(self):
        super().__init__(
            name="web_search_deepseek",
            description="使用 DeepSeek 搜索网页，返回来源链接、摘要及内容概述。",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 128},
                    "count": {"type": "integer", "minimum": 1, "maximum": 50},
                },
                "required": ["query"],
            },
        )

    async def call(self, context, **kwargs):
        settings = context.context.context.get_config()["provider_settings"]
        data = await request(
            settings,
            "search",
            {
                "query": kwargs["query"],
                "count": kwargs.get("count", 5),
                "need_content": False,
            },
        )
        if not isinstance(data.get("results"), list):
            raise WenshuError("DeepSeek 搜索结果缺少 results 列表")
        return json.dumps(data, ensure_ascii=False)


class DeepSeekFetchWebPageTool(FunctionTool):
    def __init__(self):
        super().__init__(
            name="deepseek_fetch_web_page",
            description="读取本任务已搜索到的网页，返回标题与正文。",
            parameters={
                "type": "object",
                "properties": {"url": {"type": "string", "maxLength": 8192}},
                "required": ["url"],
            },
        )

    async def call(self, context, **kwargs):
        settings = context.context.context.get_config()["provider_settings"]
        data = await request(settings, "fetch", {"url": kwargs["url"]})
        if not isinstance(data.get("content"), str) or not data["content"].strip():
            raise WenshuError("DeepSeek 网页读取未返回有效内容")
        return json.dumps(data, ensure_ascii=False)
