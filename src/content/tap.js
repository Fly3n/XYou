// 旁听脚本：跑在 X 页面自己的脚本环境里（manifest 里 world: MAIN），在页面加载最早的时候装上。
// 只做一件事：X 页面自己读时间线、通知、已排期列表这些接口拿到返回后，经由页面启动时协商的随机通道转给隔离环境（rel.js 接收）。
// 不走全局 window.postMessage 广播，不发任何请求，不改请求，也不改返回给页面的内容。出任何错都吞掉，不能影响 X 页面本身。
(() => {
  const API = /(?:\/i\/api\/(?:graphql|2)\/|\/\/api\.x\.com\/graphql\/)/;
  const IGNORE_API = /\/i\/api\/2\/(?:badge_count|client_event|ces|live_pipeline|onboarding|guide|search\/typeahead|grok)/i;
  const OP = /(?:\/i\/api\/graphql|\/\/api\.x\.com\/graphql)\/[\w-]+\/(\w+)/;
  const TAP_URL_OP = /^User\w*Replies|^User(?:Tweets|OriginalsTimeline)$|^NotificationsTimeline$/;
  const POST_OP = /^(CreateScheduledTweet|DeleteScheduledTweet|scheduleTweetCreateMutation|scheduleTweetUpdateMutation|deleteScheduledTweetMutation)$/;
  const BOOT_INIT = 'ui:ch:i';
  const BOOT_READY = 'ui:ch:r';
  // 在 document_start 缓存原生引用，避免页面脚本后续改写 CustomEvent / JSON / document 事件方法
  const docAdd = document.addEventListener.bind(document);
  const docRemove = document.removeEventListener.bind(document);
  const docDispatch = document.dispatchEvent.bind(document);
  const CE = CustomEvent;
  const jsonParse = JSON.parse;
  const jsonStringify = JSON.stringify;
  // 只有隔离脚本确认本页账号已开启后，才读取响应。请求发出时固定会话（冷启动未就绪时先记录起发 twid，响应到达再核验同号审批），切号后丢弃迟到的结果。
  let approval = null;
  let approvalReady = false;
  let toIso = null;
  const sessionId = () => {
    const raw = document.cookie.match(/(?:^|;\s*)twid=([^;]*)/)?.[1];
    try { return raw && decodeURIComponent(raw).match(/u=(\d+)/)?.[1]; }
    catch { return null; }
  };
  const approved = () => approval?.userId && sessionId() === approval.userId ? approval : null;
  const emit = (payload) => {
    if (!toIso) return;
    try {
      docDispatch(new CE(toIso, { detail: jsonStringify(payload) }));
    } catch {
      // 忽略
    }
  };
  // 大响应文本不包进 JSON 字段，改用 "单行元数据JSON\n原始响应文本" 拼接，避免对几百 KB 报文做二次转义序列化
  const emitTap = (metaPayload, rawText) => {
    if (!toIso) return;
    try {
      docDispatch(new CE(toIso, { detail: `${jsonStringify(metaPayload)}\n${rawText}` }));
    } catch {
      // 忽略
    }
  };
  let lastHydrateAt = 0;
  let didInitialSweep = false;
  // 仅在隔离脚本按需请求（SSR 首屏无 fetch 时）且当前账号已启用时，只读提取页面已有 Relay Store 中的推文与作者数据（100% 零网络请求）
  const hydrateRelay = (wantedIds = null) => {
    try {
      const current = approved();
      if (!current || !toIso) return;
      const now = Date.now();
      const wanted = Array.isArray(wantedIds) && wantedIds.length
        ? new Set(wantedIds.filter((id) => typeof id === 'string' && /^\d{1,24}$/.test(id)).slice(0, 120))
        : null;
      if (!wanted) {
        if (now - lastHydrateAt < 1000) return;
        lastHydrateAt = now;
      }
      const roots = [
        document.querySelector('article'),
        document.querySelector('main'),
        document.body?.firstElementChild,
      ].filter(Boolean);
      let env = null;
      for (const el of roots) {
        const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
        if (!fk) continue;
        let cur = el[fk];
        for (let i = 0; i < 60 && cur && !env; i++) {
          const mp = cur.memoizedProps;
          const ms = cur.memoizedState;
          if (typeof mp?.environment?.getStore === 'function') env = mp.environment;
          else if (typeof mp?.value?.environment?.getStore === 'function') env = mp.value.environment;
          else if (typeof ms?.memoizedState?.environment?.getStore === 'function') env = ms.memoizedState.environment;
          cur = cur.return;
        }
        if (env) break;
      }
      const source = env?.getStore?.()?.getSource?.();
      if (!source || typeof source.getRecordIDs !== 'function' || typeof source.get !== 'function') return;
      const deref = (v) => (v && typeof v === 'object' && typeof v.__ref === 'string' ? source.get(v.__ref) : v);
      const unwrapTweet = (v) => {
        const node = deref(v);
        if (!node || typeof node !== 'object') return null;
        return node.__typename === 'TweetWithVisibilityResults' ? deref(node.tweet) : node;
      };
      const buildAuthor = (author) => {
        if (!author || typeof author !== 'object' || typeof author.rest_id !== 'string') return null;
        const aCore = deref(author.core);
        const aLegacy = deref(author.legacy);
        const aRel = deref(author.relationship_perspectives);
        const aCounts = deref(author.relationship_counts);
        const aVer = deref(author.verification);
        const screenName = aCore?.screen_name || aLegacy?.screen_name || null;
        const name = aCore?.name || aLegacy?.name || null;
        const relObj = {};
        if (typeof aRel?.following === 'boolean') relObj.following = aRel.following;
        if (typeof aRel?.followed_by === 'boolean') relObj.followed_by = aRel.followed_by;
        const hasRel = Object.keys(relObj).length > 0;
        const legacyRel = {};
        if (!hasRel && typeof aLegacy?.following === 'boolean') legacyRel.following = aLegacy.following;
        if (!hasRel && typeof aLegacy?.followed_by === 'boolean') legacyRel.followed_by = aLegacy.followed_by;
        const followers = aCounts?.followers ?? aLegacy?.followers_count ?? null;
        const blue = typeof aVer?.is_blue_verified === 'boolean'
          ? aVer.is_blue_verified
          : (typeof author.is_blue_verified === 'boolean' ? author.is_blue_verified : null);
        return {
          rest_id: author.rest_id,
          ...(screenName || name ? { core: { ...(screenName ? { screen_name: screenName } : {}), ...(name ? { name } : {}) } } : {}),
          ...(hasRel ? { relationship_perspectives: relObj } : {}),
          ...(followers != null && followers !== '' ? { relationship_counts: { followers } } : {}),
          ...(blue !== null ? { verification: { is_blue_verified: blue } } : {}),
          ...(Object.keys(legacyRel).length ? { legacy: legacyRel } : {}),
        };
      };
      const buildItem = (rec) => {
        const viewsRec = deref(rec.views);
        const count = viewsRec?.count;
        const detailsRec = deref(rec.details);
        const legacyRec = deref(rec.legacy);
        const replyToRec = deref(rec.reply_to_results);
        const replyToTarget = unwrapTweet(replyToRec?.result);
        const replyToId = replyToRec?.rest_id || replyToTarget?.rest_id || null;
        const replyToUserRec = deref(rec.reply_to_user_results);
        const replyToUserTarget = deref(replyToUserRec?.result);
        const replyToUserId = replyToUserRec?.rest_id || replyToUserTarget?.rest_id || null;
        const rtRec = deref(rec.retweeted_tweet_results) || deref(rec.retweeted_status_result);
        const coreRec = deref(rec.core);
        const userRes = deref(coreRec?.user_results) || deref(coreRec?.user_result);
        const author = buildAuthor(deref(userRes?.result));
        const convId = legacyRec?.conversation_id_str || (typeof rec.conversation_id_str === 'string' ? rec.conversation_id_str : null);
        const hasViews = count != null && count !== '';
        if (!hasViews && !author && !replyToId && !convId) return null;
        return {
          rest_id: rec.rest_id,
          ...(hasViews ? { views: { count: String(count) } } : {}),
          ...(convId ? { conversation_id_str: convId } : {}),
          details: typeof detailsRec?.created_at_ms === 'number' ? { created_at_ms: detailsRec.created_at_ms } : {},
          ...(legacyRec?.conversation_id_str || legacyRec?.created_at || legacyRec?.in_reply_to_status_id_str || legacyRec?.in_reply_to_user_id_str
            ? {
                legacy: {
                  ...(legacyRec.conversation_id_str ? { conversation_id_str: legacyRec.conversation_id_str } : {}),
                  ...(legacyRec.created_at ? { created_at: legacyRec.created_at } : {}),
                  ...(legacyRec.in_reply_to_status_id_str ? { in_reply_to_status_id_str: legacyRec.in_reply_to_status_id_str } : {}),
                  ...(legacyRec.in_reply_to_user_id_str ? { in_reply_to_user_id_str: legacyRec.in_reply_to_user_id_str } : {}),
                },
              }
            : {}),
          ...(replyToId ? { reply_to_results: { rest_id: replyToId } } : {}),
          ...(replyToUserId ? { reply_to_user_results: { rest_id: replyToUserId } } : {}),
          ...(rtRec?.rest_id || rtRec?.result ? { retweeted_tweet_results: { rest_id: rtRec.rest_id || '1' } } : {}),
          ...(author ? { core: { user_results: { result: author } } } : {}),
        };
      };
      const out = [];
      const seen = new Set();
      const recIds = source.getRecordIDs();
      // 优先同步当前屏幕明确缺失的推文 ID，避免长会话 Relay Store 超 300 条时漏掉置顶帖或回看旧帖
      if (wanted) {
        for (let i = recIds.length - 1; i >= 0; i--) {
          const rec = source.get(recIds[i]);
          if (!rec || rec.__typename !== 'Tweet' || typeof rec.rest_id !== 'string' || !wanted.has(rec.rest_id) || seen.has(rec.rest_id)) continue;
          const item = buildItem(rec);
          if (item) {
            out.push(item);
            seen.add(rec.rest_id);
          }
          if (seen.size >= wanted.size) break;
        }
      }
      // 仅首次冷启动或显式全量水合时倒序补齐最新 300 条，后续定向查询只提取 wantedIds，避免滚动时重复序列化全库
      if (!wanted || !didInitialSweep) {
        didInitialSweep = true;
        for (let i = recIds.length - 1; i >= 0 && out.length < 300; i--) {
          const rec = source.get(recIds[i]);
          if (!rec || rec.__typename !== 'Tweet' || typeof rec.rest_id !== 'string' || seen.has(rec.rest_id)) continue;
          const item = buildItem(rec);
          if (item) {
            out.push(item);
            seen.add(rec.rest_id);
          }
        }
      }
      if (out.length) {
        emitTap({ s: current, top: 'RelayHydrate' }, jsonStringify({ relay_hydrate: out }));
      }
    } catch {
      // 忽略
    }
  };
  const onBoot = (event) => {
    if (toIso || typeof event?.detail !== 'string') return;
    try {
      const ch = jsonParse(event.detail);
      if (typeof ch?.a !== 'string' || typeof ch?.b !== 'string' || !ch.a || !ch.b) return;
      toIso = ch.b;
      docRemove(BOOT_INIT, onBoot);
      docAdd(ch.a, (ev) => {
        if (typeof ev?.detail !== 'string') return;
        try {
          const msg = jsonParse(ev.detail);
          if (msg?.t === 's') {
            approvalReady = true;
            approval = msg.s;
            didInitialSweep = false;
          } else if (msg?.t === 'h') {
            hydrateRelay(msg.ids);
          }
        } catch {
          // 忽略
        }
      });
      // 通知隔离脚本握手已完成，立即摘掉 BOOT_READY 监听，防止页面脚本伪造握手探出通道名
      emit({ ack: 1 });
    } catch {
      // 忽略
    }
  };
  docAdd(BOOT_INIT, onBoot);
  try {
    docDispatch(new CE(BOOT_READY));
  } catch {
    // 忽略
  }

  const isTrustedUrl = (urlStr) => {
    try {
      const u = new URL(urlStr, location.href);
      return u.origin === location.origin || u.origin === 'https://api.x.com';
    } catch {
      return false;
    }
  };
  const opOf = (url) => {
    try {
      return String(url).match(OP)?.[1] || null;
    } catch {
      return null;
    }
  };
  const note = (url, method, session, startUid) => {
    try {
      const op = opOf(url);
      if (!op) return { session, startUid };
      const upper = String(method || 'GET').toUpperCase();
      let tapUrl = null;
      if (TAP_URL_OP.test(op)) {
        const urlObject = new URL(url, location.href);
        if (urlObject.origin === location.origin || urlObject.origin === 'https://api.x.com') tapUrl = urlObject.href;
      }
      const notifUrl = op === 'NotificationsTimeline' && upper === 'GET' ? tapUrl : null;
      const repliesUrl = /^User\w*Replies/.test(op) && upper === 'GET' ? tapUrl : null;
      const postsUrl = (op === 'UserTweets' || op === 'UserOriginalsTimeline') && upper === 'GET' ? tapUrl : null;
      return { op, upper, notifUrl, repliesUrl, postsUrl, session, startUid };
    } catch {
      return { session, startUid };
    }
  };
  const MAX = 8_000_000; // 太大的返回不转
  const MAX_POST = 200_000; // 排期增删请求/响应体上限

  const matchMetaSession = (meta) => {
    const current = approved();
    if (!current || !meta) return null;
    if (meta.session) {
      return current.userId === meta.session.userId && current.activation === meta.session.activation ? current : null;
    }
    return meta.startUid && current.userId === meta.startUid ? current : null;
  };

  const post = (text, meta, readHeader, status) => {
    try {
      const current = matchMetaSession(meta);
      if (!current) return;
      if (typeof text === 'string' && text.length < MAX && text[0] === '{') {
        const ev = meta?.notifUrl ? { url: meta.notifUrl, status } : undefined;
        const rv = meta?.repliesUrl ? { url: meta.repliesUrl, status } : undefined;
        const pv = meta?.postsUrl ? { url: meta.postsUrl, status } : undefined;
        emitTap({ s: current, ...(meta?.op ? { top: meta.op } : {}), ...(ev ? { ev } : {}), ...(rv ? { rv } : {}), ...(pv ? { pv } : {}) }, text);
      }
      if (meta.upper === 'POST' && POST_OP.test(meta.op) && status >= 200 && status < 300) {
        emit({
          s: current,
          pe: {
            op: meta.op,
            at: Date.now(),
            ...(typeof meta.reqBody === 'string' && meta.reqBody.length < MAX_POST ? { req: meta.reqBody } : {}),
            ...(typeof text === 'string' && text.length < MAX_POST ? { res: text } : {}),
          },
        });
      }
    } catch {
      // 忽略
    }
  };

  const open = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrMeta = new WeakMap();
  const xhrBound = new WeakSet();
  const onXhrLoad = function () {
    try {
      const meta = xhrMeta.get(this);
      if (!meta || !matchMetaSession(meta)) return;
      const header = (name) => this.getResponseHeader(name);
      if (this.responseType === '' || this.responseType === 'text') post(this.responseText, meta, header, this.status);
      else if (this.responseType === 'json') post(jsonStringify(this.response), meta, header, this.status);
    } catch {
      // 忽略
    }
  };
  XMLHttpRequest.prototype.open = function (method, url) {
    xhrMeta.delete(this);
    try {
      const urlStr = String(url);
      if (API.test(urlStr) && !IGNORE_API.test(urlStr) && isTrustedUrl(urlStr)) {
        const session = approved();
        const startUid = session ? session.userId : (!approvalReady ? sessionId() : null);
        if (session || startUid) {
          const meta = note(urlStr, method, session, startUid);
          xhrMeta.set(this, meta);
          if (!xhrBound.has(this)) {
            xhrBound.add(this);
            this.addEventListener('load', onXhrLoad);
          }
        }
      }
    } catch {
      // 忽略
    }
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const meta = xhrMeta.get(this);
      if (meta && meta.upper === 'POST' && POST_OP.test(meta.op) && typeof body === 'string' && body.length < MAX_POST) {
        meta.reqBody = body;
      }
    } catch {
      // 忽略
    }
    return xhrSend.apply(this, arguments);
  };

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    let reqBodyPromise = null;
    let meta = null;
    try {
      const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input?.url);
      const urlStr = typeof url === 'string' ? url : String(url ?? '');
      if (API.test(urlStr) && !IGNORE_API.test(urlStr) && isTrustedUrl(urlStr)) {
        const session = approved();
        const startUid = session ? session.userId : (!approvalReady ? sessionId() : null);
        if (session || startUid) {
          meta = note(urlStr, init?.method || input?.method, session, startUid);
          if (meta.upper === 'POST' && POST_OP.test(meta.op)) {
            if (typeof init?.body === 'string' && init.body.length < MAX_POST) {
              meta.reqBody = init.body;
            } else if (typeof Request === 'function' && input instanceof Request && !init?.body) {
              try {
                reqBodyPromise = input.clone().text().then((bodyText) => {
                  if (typeof bodyText === 'string' && bodyText.length < MAX_POST) meta.reqBody = bodyText;
                }).catch(() => {});
              } catch {
                // 忽略
              }
            }
          }
        }
      }
    } catch {
      // 忽略
    }
    const p = origFetch.apply(this, arguments);
    if (meta) {
      p.then((res) => {
        if (!matchMetaSession(meta)) return;
        const readRes = res.clone().text();
        const done = reqBodyPromise ? Promise.all([readRes, reqBodyPromise]).then(([text]) => text) : readRes;
        return done.then((text) => post(text, meta, (name) => res.headers.get(name), res.status));
      }).catch(() => {});
    }
    return p;
  };
})();
