/** 内置插件在页面中的名称和功能说明。 */
export const BUILTIN_PLUGIN_LABELS:Record<string,{name:string;summary:string}>={
 'ds-bot':{name:'机器人团队',summary:'创建机器人，设置角色和模型，通过群聊协作并管理记忆。'},
 'dyworker-terminal':{name:'终端',summary:'在当前工作文件夹中运行命令。'},
 'dyworker-context':{name:'上下文面板',summary:'查看任务的上下文占用、使用趋势和用量汇总。'},
 '@deepseek-ai/dsh-client-ui-trajectory':{name:'执行轨迹',summary:'官方 DSH 轨迹账本与时间线视图，查看请求、步骤、工具调用与耗时。'},
 'dyworker-knowledge-base':{name:'知识库',summary:'导入、整理和检索本地资料。'},
 'dyworker-oauth':{name:'统一身份认证',summary:'通过 OIDC 统一身份认证登录账号，自动续期并为受支持的业务技能安全注入凭证。'},
 'dyworker-remote-relay':{name:'App 远程连接',summary:'通过端到端加密服务中继连接移动端 App，远程查看会话、审批任务并安全预览文件。'},
};
