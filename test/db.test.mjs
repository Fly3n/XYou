import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';

import { OUT, clearEvents, getEvents, pruneEvents, putEvents, putEventsDetailed } from '../src/db.js';

test('重复抓取同一条：主键去重，并保留已知的根帖归属和正文', async () => {
  const account = 'merge-test';
  await clearEvents(account);
  try {
    const inbound = {
      id: '1',
      actor_id: '2',
      actor_handle: 'Fan',
      actor_name: 'Fan',
      actor_avatar: 'avatar.jpg',
      created_at: 1_000,
      target_post_id: '10',
      conversation_id: '10',
      root_mine: true,
      text: '原来的正文',
    };
    assert.equal(await putEvents(account, [inbound]), 1);
    assert.equal(await putEvents(account, [{ ...inbound, actor_avatar: '', root_mine: null, text: '' }]), 0);
    let [row] = await getEvents(account);
    assert.deepEqual(
      [row.root_mine, row.text, row.actor_avatar],
      [true, '原来的正文', 'avatar.jpg'],
      '空值不能覆盖已知事实',
    );

    assert.equal(await putEvents(account, [{ ...inbound, root_mine: false, text: '更新后的正文' }]), 0);
    [row] = await getEvents(account);
    assert.deepEqual([row.root_mine, row.text], [false, '更新后的正文'], '新的有效值照常更新');

    const outbound = {
      id: '2',
      created_at: 2_000,
      reply_to_id: '20',
      to_user_id: '9',
      root_user_id: '9',
      root_handle: 'Other',
      conversation_id: '20',
      own: true,
      text: '我的回复',
    };
    assert.equal(await putEvents(account, [outbound], OUT), 1);
    assert.equal(await putEvents(account, [{ ...outbound, root_user_id: null, root_handle: null, own: undefined, text: '' }], OUT), 0);
    let [out] = await getEvents(account, OUT);
    assert.deepEqual([out.root_user_id, out.root_handle, out.own, out.text], ['9', 'Other', true, '我的回复']);

    // 同批次出现重复 ID：只算新增 1 条，且后项空值不覆盖前项已知事实
    const dupBatchAdded = await putEvents(account, [
      { ...inbound, id: 'dup-1', root_mine: true, text: '已知首条正文' },
      { ...inbound, id: 'dup-1', root_mine: null, text: '' },
    ]);
    assert.equal(dupBatchAdded, 1, '同批次重复 ID 只计新增 1 条');
    const dupRow = (await getEvents(account)).find((r) => r.id === 'dup-1');
    assert.deepEqual([dupRow.root_mine, dupRow.text], [true, '已知首条正文'], '同批次重复 ID 保留已知事实');

    // putEventsDetailed：完全相同记录跳过写入（updated === 0），补齐新字段时 updated === 1
    assert.deepEqual(
      await putEventsDetailed(account, [{ ...inbound, id: 'dup-1', root_mine: true, text: '已知首条正文' }]),
      { added: 0, updated: 0 },
      '完全未变化时跳过重复写入',
    );
    assert.deepEqual(
      await putEventsDetailed(account, [{ ...inbound, id: 'dup-1', blue_verified: true }]),
      { added: 0, updated: 1 },
      '补齐蓝 V 字段时返回 updated=1',
    );

    // 跨分批阈值（> 1000 条）写入与按 [account, created_at] 复合索引精准清理过期记录
    const bulk = Array.from({ length: 1205 }, (_, i) => ({
      ...inbound,
      id: `bulk-${i}`,
      created_at: i < 5 ? 100 + i : 50_000 + i,
    }));
    assert.equal(await putEvents(account, bulk), 1205, '分批写入 > 1000 条全部入库');
    assert.equal(await pruneEvents(account, 500), 5, '复合索引精准删除 created_at < beforeTs 的 5 条过期记录');
    assert.equal((await getEvents(account)).some((r) => r.created_at < 500), false);
  } finally {
    await clearEvents(account);
  }
});
