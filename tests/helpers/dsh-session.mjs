import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session';
import { ArraySessionData } from '@deepseek-ai/dsh-session-data';

/** 为测试创建并公告一个挂载到官方 SessionStore 的可写 DSH Session。 */
export function createTestDshSession(ctx, id, { meta = {} } = {}) {
  const log = checkSessionLog(id, buildSessionHeader(id, meta), [], undefined, 'snapshot');
  const data = new ArraySessionData(log, ctx.sessionData);
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  return session;
}
