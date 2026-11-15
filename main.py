"""文枢入口：插件注册、服务组装与生命周期。"""

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star, StarTools

from .services.pipeline import Pipeline
from .services.records import Records
from .services.web_api import WebApi

PLUGIN_NAME = "astrbot_plugin_wenshu"


class Wenshu(Star):
    def __init__(self, context: Context, config: AstrBotConfig):
        super().__init__(context)
        records = Records(StarTools.get_data_dir(PLUGIN_NAME))
        self.pipeline = Pipeline(context, config, records)
        self.web = WebApi(context, PLUGIN_NAME, self.pipeline)

    async def initialize(self):
        await self.pipeline.records.load()
        self.web.register()
        logger.info("文枢：已加载，预设仅用于独立请求")

    @filter.event_message_type(filter.EventMessageType.ALL, priority=100)
    async def route(self, event: AstrMessageEvent):
        """命中预设时独立检测并生成文案；其余消息保持原有流程。"""
        await self.pipeline.handle(event)

    async def terminate(self):
        await self.pipeline.close()
        self.web.close()
