// 发帖排期档位与防撞纯逻辑（src/content/schedule.js）
// 运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import '../src/content/schedule.js';

test('排期档位：07:00–24:00 半小时一档，过去与过近的档跳过，刚发帖后自动顺延', () => {
  const { buildDaySlots, buildSchedulePlan } = globalThis.XIRSchedule;
  const at = (h, m, dayOffset = 0) => new Date(2026, 10, 20 + dayOffset, h, m, 0, 0).getTime();

  // 中午 12:00 打开：12:00 仍在归属上限（12:14）内，保留 12:00（late: true）作为补发首档，最后一个是 24:00
  const noon = buildDaySlots({ nowTs: at(12, 0), dayOffset: 0 });
  assert.equal(noon.slots[0].label, '12:00');
  assert.equal(noon.slots[0].late, true);
  assert.equal(noon.slots[1].label, '12:30');
  assert.equal(noon.slots[1].late, false);
  assert.equal(noon.slots[noon.slots.length - 1].label, '24:00');

  // 12:25 打开：距离 12:30 还有 5 分钟，12:30 档保留（未过点，late: false）
  const tight = buildDaySlots({ nowTs: at(12, 25), dayOffset: 0 });
  assert.equal(tight.slots[0].label, '12:30');
  assert.equal(tight.slots[0].late, false);

  // 12:27 打开：12:30 往后 +3m = 12:33 >= 12:32（now + 5m），12:30 档保留且落点在 12:32–12:33
  const near = buildDaySlots({ nowTs: at(12, 27), dayOffset: 0 });
  assert.equal(near.slots[0].label, '12:30');
  for (const r of [0, 0.5, 0.99]) {
    const picked = globalThis.XIRSchedule.pickJitteredTime(at(12, 30), { nowTs: at(12, 27), random: () => r, mode: 'slot' });
    assert.ok(picked >= at(12, 32) && picked <= at(12, 33), `12:27 选 12:30 应落在 12:32–12:33，实际 ${new Date(picked).toTimeString()}`);
  }

  // 12:29 打开：12:30 归属上限为 12:44 >= 12:34（now + 5m），12:30 档仍保留并顺延到 12:34–12:36
  const nearBefore = buildDaySlots({ nowTs: at(12, 29), dayOffset: 0 });
  assert.equal(nearBefore.slots[0].label, '12:30');
  assert.equal(nearBefore.slots[0].late, false);
  for (const r of [0, 0.5, 0.99]) {
    const picked = globalThis.XIRSchedule.pickJitteredTime(at(12, 30), { nowTs: at(12, 29), random: () => r, mode: 'slot' });
    assert.ok(picked >= at(12, 34) && picked <= at(12, 36), `12:29 选 12:30 应顺延到 12:34–12:36，实际 ${new Date(picked).toTimeString()}`);
  }

  // 过点补发回归（方案 A）：14:00 发帖、15:04 打开半小时档 -> 15:00 档保留（late: true），点击落在 15:09–15:11 且严格 <= 15:14（绝不越界占 15:30 档）
  const catchup = buildDaySlots({ nowTs: at(15, 4), dayOffset: 0, lastPostAt: at(14, 0) });
  assert.equal(catchup.slots[0].label, '15:00');
  assert.equal(catchup.slots[0].late, true);
  assert.equal(catchup.slots[0].occupied, false);
  assert.equal(catchup.slots[1].label, '15:30');
  for (const mode of ['slot', 'next']) {
    for (const r of [0, 0.5, 0.99]) {
      const picked = globalThis.XIRSchedule.pickJitteredTime(at(15, 0), { nowTs: at(15, 4), lastPostAt: at(14, 0), random: () => r, mode });
      assert.ok(picked >= at(15, 9) && picked <= at(15, 14), `15:04 ${mode} 补发 15:00 档应落在 15:09–15:14，实际 ${new Date(picked).toTimeString()}`);
    }
  }
  // 15:09 打开：now + 5m = 15:14 刚好卡在 15:00 档归属上限，仍保留且唯一落点为 15:14
  const catchupEdge = buildDaySlots({ nowTs: at(15, 9), dayOffset: 0, lastPostAt: at(14, 0) });
  assert.equal(catchupEdge.slots[0].label, '15:00');
  assert.equal(catchupEdge.slots[0].late, true);
  assert.equal(globalThis.XIRSchedule.pickJitteredTime(at(15, 0), { nowTs: at(15, 9), lastPostAt: at(14, 0), mode: 'slot' }), at(15, 14));
  // 15:10 打开：now + 5m = 15:15 已进入 15:30 档归属区，15:00 档自动隐藏，首档切到 15:30
  const catchupPassed = buildDaySlots({ nowTs: at(15, 10), dayOffset: 0, lastPostAt: at(14, 0) });
  assert.equal(catchupPassed.slots[0].label, '15:30');
  assert.equal(catchupPassed.slots[0].late, false);
  // 15:04 打开但 15:31 已有排期：15:09–15:14 距 15:31 均不足 25 分钟，15:00 档自动标为夹缝不可用
  const catchupTooClose = buildDaySlots({
    nowTs: at(15, 4),
    dayOffset: 0,
    lastPostAt: at(14, 0),
    scheduled: [{ id: 'next-1531', executeAt: at(15, 31) }],
  });
  assert.equal(catchupTooClose.slots[0].label, '15:00');
  assert.equal(catchupTooClose.slots[0].occupied, true);
  assert.equal(catchupTooClose.slots[0].tooClose, true);

  // 真实场景回归：14:19 发帖、14:52 排档，已满 30 分钟且未过 15:00 -> 首档为 15:00
  const realCase = buildDaySlots({ nowTs: at(14, 52), dayOffset: 0, lastPostAt: at(14, 19) });
  assert.equal(realCase.slots[0].label, '15:00');
  for (const mode of ['slot', 'next']) {
    for (const r of [0, 0.5, 0.99]) {
      const picked = globalThis.XIRSchedule.pickJitteredTime(at(15, 0), { nowTs: at(14, 52), lastPostAt: at(14, 19), random: () => r, mode });
      assert.ok(picked >= at(14, 57), `${mode} 模式填入时间应 >= now + 5m (14:57)`);
    }
  }

  // 12:19 刚发过主帖，12:20 打开：12:19 + 30m = 12:49 > 12:45（12:30 + 15m），跳过 12:30 从 13:00 开始
  const justPosted = buildDaySlots({ nowTs: at(12, 20), dayOffset: 0, lastPostAt: at(12, 19) });
  assert.equal(justPosted.slots[0].label, '13:00');
  // 12:05 刚发过主帖，12:20 打开：12:05 + 30m = 12:35 <= 12:45（12:30 + 15m），保留 12:30 档
  const postedEarlier = buildDaySlots({ nowTs: at(12, 20), dayOffset: 0, lastPostAt: at(12, 5) });
  assert.equal(postedEarlier.slots[0].label, '12:30');
  for (const r of [0, 0.5, 0.99]) {
    const pickedNext = globalThis.XIRSchedule.pickJitteredTime(at(12, 30), { nowTs: at(12, 20), lastPostAt: at(12, 5), random: () => r, mode: 'next' });
    assert.ok(pickedNext >= at(12, 35) && pickedNext <= at(12, 45), `12:05 刚发主帖后下一空档应落在 12:35–12:45，实际 ${new Date(pickedNext).toTimeString()}`);
    const pickedSlot = globalThis.XIRSchedule.pickJitteredTime(at(12, 30), { nowTs: at(12, 20), lastPostAt: at(12, 5), random: () => r, mode: 'slot' });
    assert.ok(pickedSlot >= at(12, 35) && pickedSlot <= at(12, 37), `12:05 刚发主帖后手点 12:30 档应就近落在 12:35–12:37，实际 ${new Date(pickedSlot).toTimeString()}`);
  }
  // 真实场景回归：13:36 已发排期/主帖、13:50 打开，下一档应为 14:00（落 14:06–14:15）而非直接跳到 14:30
  for (const ctx of [
    { recentSent: [{ id: 'sent-1336', executeAt: at(13, 36) }], lastPostAt: 0 },
    { recentSent: [], lastPostAt: at(13, 36) },
  ]) {
    const day1400 = buildDaySlots({ nowTs: at(13, 50), dayOffset: 0, scheduled: [{ id: 'next-2001', executeAt: at(20, 1) }], ...ctx });
    assert.equal(day1400.slots[0].label, '14:00');
    assert.equal(day1400.slots[0].occupied, false);
    for (const r of [0, 0.5, 0.99]) {
      const pickedNext = globalThis.XIRSchedule.pickJitteredTime(at(14, 0), { nowTs: at(13, 50), ...ctx, random: () => r, mode: 'next' });
      assert.ok(pickedNext >= at(14, 6) && pickedNext <= at(14, 15), `13:36 已发后下一空档应落在 14:06–14:15，实际 ${new Date(pickedNext).toTimeString()}`);
      const pickedSlot = globalThis.XIRSchedule.pickJitteredTime(at(14, 0), { nowTs: at(13, 50), ...ctx, random: () => r, mode: 'slot' });
      assert.ok(pickedSlot >= at(14, 6) && pickedSlot <= at(14, 8), `13:36 已发后手点 14:00 档应落在 14:06–14:08，实际 ${new Date(pickedSlot).toTimeString()}`);
    }
  }
  // 13:46 已发、13:50 打开：13:46 + 30m = 14:16 > 14:15，自动跳过 14:00 从 14:30 开始
  const sent1346 = buildDaySlots({ nowTs: at(13, 50), dayOffset: 0, lastPostAt: at(13, 46) });
  assert.equal(sent1346.slots[0].label, '14:30');
  // 13:36 已发 + 14:28 已有排期：14:00 档内无法同时满足 >=14:06 且距 14:28 >=25m（<=14:03），自动标为夹缝不可用
  const tightGap = buildDaySlots({
    nowTs: at(13, 50),
    dayOffset: 0,
    recentSent: [{ id: 'sent-1336', executeAt: at(13, 36) }],
    scheduled: [{ id: 'next-1428', executeAt: at(14, 28) }],
  });
  assert.equal(tightGap.slots[0].label, '14:00');
  assert.equal(tightGap.slots[0].occupied, true);
  assert.equal(tightGap.slots[0].tooClose, true);
  // 12:02 刚发过主帖，12:20 打开：12:02 + 30m = 12:32 <= 12:33，12:30 档保留且手点自动落在 12:32–12:33
  const postedEdge = buildDaySlots({ nowTs: at(12, 20), dayOffset: 0, lastPostAt: at(12, 2) });
  assert.equal(postedEdge.slots[0].label, '12:30');
  for (const r of [0, 0.5, 0.99]) {
    const picked = globalThis.XIRSchedule.pickJitteredTime(at(12, 30), { nowTs: at(12, 20), lastPostAt: at(12, 2), random: () => r, mode: 'slot' });
    assert.ok(picked >= at(12, 32) && picked <= at(12, 33), '卡边刚发主帖时 12:30 档应落在 12:32–12:33');
  }

  // 23:56 打开：末档 24:00 不能越出当天窗口，无法满足 now + 5m，自动跳过今天末档
  const lateNight = buildDaySlots({ nowTs: at(23, 56), dayOffset: 0 });
  assert.equal(lateNight.slots.length, 0);

  // 明天完整覆盖 07:00–24:00（共 35 档）
  const plan = buildSchedulePlan({ nowTs: at(12, 0), days: 7 });
  assert.equal(plan.groups.length, 7);
  assert.equal(plan.groups[1].slots.length, 35);
  assert.equal(plan.groups[1].slots[0].label, '07:00');
  assert.equal(plan.groups[1].slots[34].label, '24:00');
});

test('排期冲突与安全间距：硬性 25 分钟防撞、优先贴合 30–40 分钟、夹缝档自动置灰与上下空档', () => {
  const { buildDaySlots, buildSchedulePlan, availableSlots, pickJitteredTime } = globalThis.XIRSchedule;
  const at = (h, m) => new Date(2026, 10, 20, h, m, 0, 0).getTime();
  const scheduled = [
    { id: '1', executeAt: at(15, 22), text: '下午茶' }, // 落在 15:30 档 [15:15, 15:45)
    { id: '2', executeAt: at(15, 45), text: '边界测试' }, // 正好 15:45，归入 16:00 档 [15:45, 16:15)，不重复占 15:30
  ];
  const day = buildDaySlots({ nowTs: at(14, 0), dayOffset: 0, scheduled });
  const byLabel = Object.fromEntries(day.slots.map((s) => [s.label, s]));
  assert.equal(byLabel['15:00'].occupied, false);
  assert.equal(byLabel['15:30'].occupied, true);
  assert.deepEqual(byLabel['15:30'].items.map((x) => x.id), ['1']);
  assert.equal(byLabel['16:00'].occupied, true);
  assert.deepEqual(byLabel['16:00'].items.map((x) => x.id), ['2']);
  assert.equal(byLabel['16:30'].occupied, false);

  // 点「具体档位 15:00」：15:22 已排，±1-3m 内（14:57-15:03）里 14:57 与 15:22 相距恰好 25 分钟，满足硬性安全间距
  for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
    const picked = pickJitteredTime(at(15, 0), { nowTs: at(14, 0), scheduled, random: () => r, mode: 'slot' });
    const diffMin = Math.round((picked - at(15, 0)) / 60_000);
    const gapMin = Math.round(Math.abs(picked - at(15, 22)) / 60_000);
    assert.ok(Math.abs(diffMin) >= 1 && Math.abs(diffMin) <= 3, `点具体档位应小幅浮动 ±1-3m，实际 ${diffMin} 分钟`);
    assert.ok(gapMin >= 25, `与 15:22 间距必须 >= 25 分钟，实际 ${gapMin} 分钟`);
  }

  // 点「下一空档 →」：前一条在 21:05（占 21:00），后面无排期 -> 落在 21:35–21:45（距 21:05 正好 30–40 分钟）
  const tightPrev = [{ id: 'p', executeAt: at(21, 5), text: '上一条' }];
  for (const r of [0, 0.3, 0.7, 0.99]) {
    const picked = pickJitteredTime(at(21, 30), { nowTs: at(20, 0), scheduled: tightPrev, random: () => r, mode: 'next' });
    const gapMin = Math.round((picked - at(21, 5)) / 60_000);
    assert.ok(gapMin >= 30 && gapMin <= 40, `应距 21:05 间隔 30-40 分钟，实际 ${gapMin} 分钟`);
  }

  // 点「下一空档 →」：前后正好差 1 小时（21:00 与 22:00）-> 居中均分落在 21:27–21:33（两边各 27–33 分钟）
  const oneHourGap = [
    { id: 'h1', executeAt: at(21, 0), text: '前' },
    { id: 'h2', executeAt: at(22, 0), text: '后' },
  ];
  for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
    const picked = pickJitteredTime(at(21, 30), { nowTs: at(20, 0), scheduled: oneHourGap, random: () => r, mode: 'next' });
    const gapPrev = Math.round((picked - at(21, 0)) / 60_000);
    const gapNext = Math.round((at(22, 0) - picked) / 60_000);
    assert.ok(gapPrev >= 27 && gapPrev <= 33 && gapNext >= 27 && gapNext <= 33, `1 小时夹缝应居中均分，实际前 ${gapPrev}m / 后 ${gapNext}m`);
  }

  // 夹缝档检测：20:50 与 21:35 之间仅隔 45 分钟，21:00 与 21:30 周围都没有 >=25m 的安全分钟，均自动置灰
  const squeezed = [
    { id: 'a', executeAt: at(20, 50), text: '前' },
    { id: 'b', executeAt: at(21, 35), text: '后' },
  ];
  const squeezedDay = buildDaySlots({ nowTs: at(20, 0), dayOffset: 0, scheduled: squeezed });
  const sqMap = Object.fromEntries(squeezedDay.slots.map((s) => [s.label, s]));
  assert.equal(sqMap['21:00'].occupied, true);
  assert.equal(sqMap['21:30'].occupied, true);
  assert.equal(sqMap['22:00'].occupied, false);

  // availableSlots 按时间顺序列出全部未占用空档，供「← 上一档」「下一空档 →」使用（20:00 处于过点宽限期，20:30 为下一未过点空档）
  const free = availableSlots(buildSchedulePlan({ nowTs: at(20, 0), days: 2, scheduled: squeezed }));
  assert.equal(free[0].label, '20:00');
  assert.equal(free[0].late, true);
  assert.equal(free[1].label, '20:30');
  assert.ok(!free.some((s) => s.ts === at(21, 0) || s.ts === at(21, 30)));

  // 窗口停留超时导致无安全分钟时：pickJitteredTime 必须返回 null，绝不绕过 25 分钟防撞
  const latePick = pickJitteredTime(at(9, 30), {
    nowTs: at(9, 29),
    scheduled: [{ id: 'next', executeAt: at(9, 55), text: '下一条' }],
    mode: 'slot',
  });
  assert.equal(latePick, null, '找不到安全分钟时应返回 null 拒绝越界填写');

  // 全天 00:00–24:00 跨天去重：今天 24:00 与明天 00:00 不得产生重复时间戳
  const fullDayPlan = buildSchedulePlan({
    nowTs: at(23, 0),
    days: 2,
    config: { startHour: 0, endHour: 24, stepMin: 30 },
  });
  const allTs = fullDayPlan.groups.flatMap((g) => g.slots.map((s) => s.ts));
  assert.equal(allTs.length, new Set(allTs).size, '全天排期不得出现重复午夜时间戳');

  // 无紧邻排期时：点具体档位做 ±1–3 分钟小幅浮动；点「下一空档」做 ±5–12 分钟自然浮动
  for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
    const pickedSlot = pickJitteredTime(at(15, 0), { nowTs: at(14, 0), scheduled: [], random: () => r, mode: 'slot' });
    const diffSlot = Math.round((pickedSlot - at(15, 0)) / 60_000);
    assert.ok(Math.abs(diffSlot) >= 1 && Math.abs(diffSlot) <= 3, `无紧邻排期点具体档位应浮动 1-3 分钟，实际 ${diffSlot}`);
    const pickedNext = pickJitteredTime(at(15, 0), { nowTs: at(14, 0), scheduled: [], random: () => r, mode: 'next' });
    const diffNext = Math.round((pickedNext - at(15, 0)) / 60_000);
    assert.ok(Math.abs(diffNext) >= 5 && Math.abs(diffNext) <= 12, `无紧邻排期点下一空档应浮动 5-12 分钟，实际 ${diffNext}`);
  }

  // 首尾档位浮动不能越出当天 07:00–24:00
  const tomorrow = buildDaySlots({ nowTs: at(12, 0), dayOffset: 1 });
  const firstSlot = tomorrow.slots[0];
  const lastSlot = tomorrow.slots.at(-1);
  const firstPicked = pickJitteredTime(firstSlot.ts, { nowTs: at(12, 0), dayStart: firstSlot.dayStart, random: () => 0 });
  const lastPicked = pickJitteredTime(lastSlot.ts, { nowTs: at(12, 0), dayStart: lastSlot.dayStart, random: () => 0.999 });
  assert.ok(firstPicked >= firstSlot.ts, '07:00 档不能向前浮动到早上 7 点前');
  assert.ok(lastPicked <= lastSlot.ts, '24:00 档不能向后浮动到次日');

  // 实际填入也要避开「现在 10 分钟」和「刚发主帖 30 分钟」两个门槛
  const boundarySlot = buildDaySlots({ nowTs: at(12, 50), scheduled: [], lastPostAt: at(12, 45) }).slots.find((slot) => slot.ts === at(13, 30));
  const boundaryPicked = pickJitteredTime(boundarySlot.ts, {
    nowTs: at(12, 50), scheduled: [], lastPostAt: at(12, 45), random: () => 0,
  });
  assert.ok(boundaryPicked >= at(13, 15), '浮动后不能早于最近主帖 30 分钟');

  // 前后参考时间差计算：有上一条和下一条都返回；后面无排期时 next 为 null；刚发主帖比更早排期近时优先显示刚发主帖
  const { neighborSummary, formatGap } = globalThis.XIRSchedule;
  const both = neighborSummary(at(22, 8), {
    scheduled: [{ id: '1', executeAt: at(21, 32) }, { id: '2', executeAt: at(22, 45) }],
    nowTs: at(20, 0),
  });
  assert.equal(both.prev.kind, 'scheduled');
  assert.equal(formatGap(both.prev.gapMs), '36 分钟');
  assert.equal(both.next.kind, 'scheduled');
  assert.equal(formatGap(both.next.gapMs), '37 分钟');

  const onlyPrevPost = neighborSummary(at(22, 8), {
    scheduled: [{ id: '1', executeAt: at(20, 0) }],
    lastPostAt: at(21, 30),
    nowTs: at(21, 40),
  });
  assert.equal(onlyPrevPost.prev.kind, 'post');
  assert.equal(formatGap(onlyPrevPost.prev.gapMs), '38 分钟');
  assert.equal(onlyPrevPost.next, null);
  assert.equal(formatGap(95 * 60_000), '1 小时 35 分钟');

  // 已到点发出的排期（无论归档进 recentSent 还是仍留在 scheduled 里自然过点）均参与 30 分钟首档顺延与「上一条」计算
  const sentRecently = [{ id: 's1', executeAt: at(14, 0), text: '刚发出的排期' }];
  const afterSentDay = buildDaySlots({ nowTs: at(14, 10), dayOffset: 0, scheduled: [], recentSent: sentRecently });
  assert.equal(afterSentDay.slots[0].label, '14:30', '14:00 排期刚到点发出，14:10 打开时首档顺延到 14:30 之后');
  const afterSentPick = pickJitteredTime(at(14, 30), {
    nowTs: at(14, 10), scheduled: [], recentSent: sentRecently, random: () => 0, mode: 'next',
  });
  assert.ok(afterSentPick >= at(14, 30), '14:00 刚到点发出后，下一空档不得早于 14:30');
  const sentNeighbor = neighborSummary(at(14, 35), { scheduled: [], recentSent: sentRecently, nowTs: at(14, 10) });
  assert.equal(sentNeighbor.prev.kind, 'sent');
  assert.equal(formatGap(sentNeighbor.prev.gapMs), '35 分钟');
  // 未触发全量校准时，scheduled 中自然过点的旧排期也同样被识别为已发参考
  const staleInList = neighborSummary(at(14, 35), { scheduled: sentRecently, nowTs: at(14, 10) });
  assert.equal(staleInList.prev.kind, 'sent');
  assert.equal(formatGap(staleInList.prev.gapMs), '35 分钟');

  // 以「现在」为基准（未选档期 / 发帖弹窗直发）：同时命中刚发主帖与下一条待发排期，含同刻 0 分钟边界
  const nowSummary = neighborSummary(at(14, 10), {
    scheduled: [{ id: 'next-1', executeAt: at(14, 45) }],
    lastPostAt: at(13, 52),
    nowTs: at(14, 10),
  });
  assert.equal(nowSummary.prev.kind, 'post');
  assert.equal(formatGap(nowSummary.prev.gapMs), '18 分钟');
  assert.equal(nowSummary.next.kind, 'scheduled');
  assert.equal(formatGap(nowSummary.next.gapMs), '35 分钟');

  const exactNowPost = neighborSummary(at(14, 10), {
    scheduled: [],
    lastPostAt: at(14, 10),
    nowTs: at(14, 10),
  });
  assert.equal(exactNowPost.prev.kind, 'post');
  assert.equal(formatGap(exactNowPost.prev.gapMs), '0 分钟');
  assert.equal(exactNowPost.next, null);
});

test('排期可配置窗口与档位间隔：自定义起止小时与 15/60 分钟档防撞联动', () => {
  const { buildDaySlots, pickJitteredTime } = globalThis.XIRSchedule;
  const at = (h, m, dayOffset = 0) => new Date(2026, 10, 20 + dayOffset, h, m, 0, 0).getTime();
  // 1) 自定义窗口 09:00–22:00，每 60 分钟一档 -> 共 14 档
  const day60 = buildDaySlots({ nowTs: at(6, 0), dayOffset: 0, config: { startHour: 9, endHour: 22, stepMin: 60 } });
  assert.equal(day60.slots[0].label, '09:00');
  assert.equal(day60.slots.at(-1).label, '22:00');
  assert.equal(day60.slots.length, 14);

  // 2) 15 分钟档位：10:00 已有排期时，相邻 10:15 档因防撞间距缩小到 12 分钟，不会整片误判为不可用
  const day15 = buildDaySlots({
    nowTs: at(9, 0),
    dayOffset: 0,
    scheduled: [{ id: 'a', executeAt: at(10, 0) }],
    config: { startHour: 9, endHour: 12, stepMin: 15 },
  });
  const s1000 = day15.slots.find((s) => s.label === '10:00');
  const s1015 = day15.slots.find((s) => s.label === '10:15');
  assert.equal(s1000.occupied, true);
  assert.equal(s1015.occupied, false, '15 分钟档防撞间距自适应为 12 分钟，相邻 10:15 仍可选');
  const picked15 = pickJitteredTime(s1015.ts, {
    nowTs: at(9, 0),
    scheduled: [{ id: 'a', executeAt: at(10, 0) }],
    random: () => 0.5,
    mode: 'slot',
    config: { startHour: 9, endHour: 12, stepMin: 15 },
  });
  assert.ok(picked15 - at(10, 0) >= 12 * 60_000, '15 分钟档选出的时间满足 12 分钟防撞间距');

  // 3) 15 分钟档在 14:52 打开时，15:00 档正常保留（全档位通用 5 分钟底线，不再被旧 10 分钟提前量吞掉）
  const day15Near = buildDaySlots({
    nowTs: at(14, 52),
    dayOffset: 0,
    config: { startHour: 7, endHour: 24, stepMin: 15 },
  });
  assert.equal(day15Near.slots[0].label, '15:00');

  // 4) 跨午夜窗口（00:00–24:00）：23:50 刚发过帖、23:55 打开，次日 00:00 档同样受 30 分钟缓冲保护，首档为 00:30
  const crossMidnight = buildDaySlots({
    nowTs: at(23, 55),
    dayOffset: 1,
    lastPostAt: at(23, 50),
    config: { startHour: 0, endHour: 24, stepMin: 30 },
  });
  assert.equal(crossMidnight.slots[0].label, '00:30');

  // 5) 手动自定义任意分钟间隔（15–240 分钟，如 25 / 40 / 45 / 240，越界自动夹回）
  const day40 = buildDaySlots({ nowTs: at(6, 0), dayOffset: 0, config: { startHour: 7, endHour: 10, stepMin: 40 } });
  assert.deepEqual(day40.slots.map((s) => s.label), ['07:00', '07:40', '08:20', '09:00', '09:40']);
  const day45 = buildDaySlots({ nowTs: at(15, 6), dayOffset: 0, config: { startHour: 15, endHour: 18, stepMin: 45 } });
  assert.equal(day45.slots[0].label, '15:00');
  assert.equal(day45.slots[0].late, true);
  assert.equal(day45.slots[1].label, '15:45');
  assert.equal(globalThis.XIRSchedule.resolveConfig({ stepMin: 5 }).stepMin, 15);
  assert.equal(globalThis.XIRSchedule.resolveConfig({ stepMin: 300 }).stepMin, 240);
  assert.equal(globalThis.XIRSchedule.resolveConfig({ stepMin: 25 }).forwardMax, 12);
});

test('排期界面观察器生命周期：关闭或切出账号时必须 disconnect，零空转 MutationObserver', async () => {
  const pageCoreCode = readFileSync(new URL('../src/content/page-core.js', import.meta.url), 'utf8');
  const code = readFileSync(new URL('../src/content/schedule-ui.js', import.meta.url), 'utf8');
  let observing = false;
  let disconnectCount = 0;
  let onSessionCb = null;
  let currentSession = { account: 'uid-1', userId: '1', activation: 1 };

  class FakeMutationObserver {
    observe() { observing = true; }
    disconnect() {
      observing = false;
      disconnectCount++;
    }
  }

  const ctx = {
    XIRSchedule: globalThis.XIRSchedule,
    XIRRel: {
      session: () => currentSession,
      onSession: (fn) => { onSessionCb = fn; },
    },
    MutationObserver: FakeMutationObserver,
    HTMLSelectElement: { prototype: {} },
    document: {
      body: {},
      visibilityState: 'visible',
      querySelectorAll: () => [],
      contains: () => false,
    },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: {
          get: async (keys) => {
            if (keys === 'snap:uid-1') return { 'snap:uid-1': { show: { schedule: true }, scheduleConfig: null } };
            if (keys === 'snap:uid-2') return { 'snap:uid-2': { show: { schedule: false }, scheduleConfig: null } };
            return {};
          },
        },
        onChanged: { addListener: () => {} },
      },
    },
    requestAnimationFrame: (fn) => fn(),
    performance: { now: () => Date.now() },
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
  };
  ctx.globalThis = ctx;
  runInNewContext(pageCoreCode, ctx);
  runInNewContext(code, ctx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(observing, true, '启用账号且开启排期时应挂载 dialogObserver');

  // 切换到未开启排期的另一个账号 uid-2 时也必须立即 disconnect，不能泄漏 MutationObserver
  const beforeSwitchDisconnect = disconnectCount;
  currentSession = { account: 'uid-2', userId: '2', activation: 2 };
  await onSessionCb(currentSession);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(observing, false, '切换到关闭排期的账号后 dialogObserver 必须停止观察');
  assert.ok(disconnectCount > beforeSwitchDisconnect, '切换到关闭排期的账号时应显式调用 disconnect()');

  // 切回启用账号后应重新挂载，再切出/停用账号后必须立即 disconnect
  currentSession = { account: 'uid-1', userId: '1', activation: 3 };
  await onSessionCb(currentSession);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(observing, true, '切回启用账号后应重新挂载 dialogObserver');

  const beforeDisconnect = disconnectCount;
  currentSession = null;
  await onSessionCb(null);
  assert.equal(observing, false, '停用或切出账号后 dialogObserver 必须停止观察');
  assert.ok(disconnectCount > beforeDisconnect, '应显式调用 dialogObserver.disconnect()');
});

test('改期识别 findEditingItem：编辑态准确排除自身原排期，新建态绝不误排除其他排期', () => {
  const { findEditingItem } = globalThis.XIRSchedule;
  const at = (h, m, dayOffset = 0) => new Date(2026, 11, 20 + dayOffset, h, m, 0, 0).getTime();
  const nowTs = at(13, 0);
  const items = [
    { id: 'past', executeAt: at(12, 30), text: '已过点排期' },
    { id: 's1', executeAt: at(14, 2), text: '两点原本要发的帖子正文' },
    { id: 's2', executeAt: at(16, 5), text: '四点的另一条帖子' },
  ];

  // 1) 编辑态 + 同分钟匹配：即使正文已被用户修改或为空，仍准确命中 s1
  assert.equal(findEditingItem(items, { isEdit: true, initialTs: at(14, 2), composeText: '刚改过文案', nowTs })?.id, 's1');
  assert.equal(findEditingItem(items, { isEdit: true, initialTs: at(14, 2), composeText: '', nowTs })?.id, 's1');

  // 2) 新建态（非编辑态）：即使 X 默认填的初始时间碰巧撞上已有排期，只要正文不一致就绝不误排除
  assert.equal(findEditingItem(items, { isEdit: false, initialTs: at(14, 2), composeText: '', nowTs }), null);
  assert.equal(findEditingItem(items, { isEdit: false, initialTs: at(14, 2), composeText: '全新帖子', nowTs }), null);
  // 非编辑态但时间+正文均完全匹配（兼容未知语种/无清除按钮的新弹窗）：允许命中
  assert.equal(findEditingItem(items, { isEdit: false, initialTs: at(14, 2), composeText: '两点原本要发的帖子正文', nowTs })?.id, 's1');

  // 3) 同一分钟有两条排期时，优先命中正文一致的那一条
  const dupMin = [
    { id: 'a', executeAt: at(14, 2), text: '第一条' },
    { id: 'b', executeAt: at(14, 2), text: '第二条' },
  ];
  assert.equal(findEditingItem(dupMin, { isEdit: true, initialTs: at(14, 2), composeText: '第二条', nowTs })?.id, 'b');

  // 4) 编辑态未读出精确分钟（如 x-web 非整刻时间）但有日期 + 正文：按同日正文匹配
  assert.equal(
    findEditingItem(items, {
      isEdit: true,
      initialTs: null,
      initialDate: { year: 2026, month: 12, day: 20 },
      composeText: '两点原本要发的帖子正文',
      nowTs,
    })?.id,
    's1',
  );

  // 5) 编辑态下弹窗已改过一次时间但尚未保存回 X 又重开排期：唯一正文仍可命中
  assert.equal(
    findEditingItem(items, { isEdit: true, initialTs: at(15, 1), composeText: '两点原本要发的帖子正文', nowTs })?.id,
    's1',
  );

  // 6) 已过点条目绝不误匹配
  assert.equal(findEditingItem(items, { isEdit: true, initialTs: at(12, 30), composeText: '已过点排期', nowTs }), null);
});

test('重点窗口 priorityWindows：支持区间与单节点，且切换每档间隔后仍按闭区间命中', () => {
  const { buildDaySlots, isPrioritySlot } = globalThis.XIRSchedule;
  const at = (h, m) => new Date(2026, 11, 20, h, m, 0, 0).getTime();
  const priorityWindows = [
    { startMin: 8 * 60, endMin: 9 * 60 + 30 }, // 08:00–09:30 区间
    { startMin: 21 * 60, endMin: 21 * 60 },    // 21:00 单节点
  ];

  // 1) 30 分钟默认间隔：08:00/08:30/09:00/09:30 与 21:00 命中，其余不命中
  const day30 = buildDaySlots({
    nowTs: at(7, 0),
    dayOffset: 0,
    config: { startHour: 7, endHour: 24, stepMin: 30, priorityWindows },
  });
  const hit30 = day30.slots.filter((s) => s.priority).map((s) => s.label);
  assert.deepEqual(hit30, ['08:00', '08:30', '09:00', '09:30', '21:00']);

  // 2) 改为 45 分钟间隔：08:00–09:30 自动命中落在区间内的 08:30 与 09:15，无需重配
  const day45 = buildDaySlots({
    nowTs: at(7, 0),
    dayOffset: 0,
    config: { startHour: 7, endHour: 24, stepMin: 45, priorityWindows },
  });
  const hit45 = day45.slots.filter((s) => s.priority).map((s) => s.label);
  assert.deepEqual(hit45, ['08:30', '09:15']);

  // 3) 未配置重点窗口时全为 false
  const plain = buildDaySlots({ nowTs: at(7, 0), dayOffset: 0 });
  assert.equal(plain.slots.some((s) => s.priority), false);
  assert.equal(isPrioritySlot(1200, []), false);

  // 4) 跨午夜重点窗口（23:00–次日 02:00）：跨零点与 24:00 均精准命中
  const overnightPw = [{ startMin: 23 * 60, endMin: 2 * 60 }];
  assert.equal(isPrioritySlot(22 * 60 + 30, overnightPw), false);
  assert.equal(isPrioritySlot(23 * 60, overnightPw), true);
  assert.equal(isPrioritySlot(24 * 60, overnightPw), true);
  assert.equal(isPrioritySlot(0, overnightPw), true);
  assert.equal(isPrioritySlot(2 * 60, overnightPw), true);
  assert.equal(isPrioritySlot(2 * 60 + 30, overnightPw), false);
});

test('跨午夜排期窗口（17:00–次日 12:00）：凌晨余档不漏、休眠区跳过、跨零点步进连贯且边界防越界', () => {
  const { buildDaySlots, buildSchedulePlan, pickJitteredTime } = globalThis.XIRSchedule;
  const at = (h, m, dayOffset = 0) => new Date(2026, 11, 20 + dayOffset, h, m, 0, 0).getTime();
  const cfg30 = { startHour: 17, endHour: 12, stepMin: 30, priorityWindows: [{ startMin: 23 * 60, endMin: 2 * 60 }] };

  // 1) 凌晨 02:00 打开：包含昨晚开启的本轮余档（02:00+..12:00），跳过 12:00–17:00 休眠区，再接今晚 17:00..23:30
  const at2am = buildDaySlots({ nowTs: at(2, 0), dayOffset: 0, config: cfg30 });
  const labels2am = at2am.slots.map((s) => s.label);
  assert.equal(labels2am[0], '02:00');
  assert.equal(at2am.slots[0].late, true);
  assert.ok(labels2am.includes('12:00'), '应包含 12:00 上界档');
  assert.ok(!labels2am.includes('12:30') && !labels2am.includes('16:30'), '休眠区 12:00–17:00 不应生成档位');
  assert.equal(labels2am[labels2am.indexOf('12:00') + 1], '17:00', '12:00 之后直接接 17:00');
  assert.equal(labels2am[labels2am.length - 1], '23:30');
  // 跨午夜重点窗口（23:00–次日 02:00）命中 02:00 与 23:00/23:30
  assert.deepEqual(at2am.slots.filter((s) => s.priority).map((s) => s.label), ['02:00', '23:00', '23:30']);

  // 2) 休眠区 14:00 打开：今天直接从 17:00 开始到 23:30，明天从 00:00 到 12:00 再接 17:00..23:30
  const plan14 = buildSchedulePlan({ nowTs: at(14, 0), days: 2, config: cfg30 });
  assert.equal(plan14.groups[0].slots[0].label, '17:00');
  assert.equal(plan14.groups[0].slots[plan14.groups[0].slots.length - 1].label, '23:30');
  assert.equal(plan14.groups[1].slots[0].label, '00:00');
  assert.ok(plan14.groups[1].slots.some((s) => s.label === '12:00'));
  assert.ok(!plan14.groups[1].slots.some((s) => s.label === '14:00'));

  // 3) 窗口首尾防越界 + 零点中间可自由微调
  const slot17 = plan14.groups[0].slots[0];
  const slot00 = plan14.groups[1].slots[0];
  const slot12 = plan14.groups[1].slots.find((s) => s.label === '12:00');
  for (const r of [0, 0.5, 0.99]) {
    const p17 = pickJitteredTime(slot17.ts, { nowTs: at(14, 0), windowMin: slot17.windowMin, windowMax: slot17.windowMax, random: () => r, mode: 'slot', config: cfg30 });
    assert.ok(p17 >= at(17, 0) && p17 <= at(17, 3), `17:00 档不得早于 17:00，实际 ${new Date(p17).toTimeString()}`);
    const p12 = pickJitteredTime(slot12.ts, { nowTs: at(14, 0), windowMin: slot12.windowMin, windowMax: slot12.windowMax, random: () => r, mode: 'slot', config: cfg30 });
    assert.ok(p12 >= at(11, 57, 1) && p12 <= at(12, 0, 1), `次日 12:00 档不得晚于 12:00，实际 ${new Date(p12).toTimeString()}`);
  }
  const p00Early = pickJitteredTime(slot00.ts, { nowTs: at(14, 0), random: () => 0, mode: 'slot', config: cfg30 });
  const p00Late = pickJitteredTime(slot00.ts, { nowTs: at(14, 0), random: () => 0.99, mode: 'slot', config: cfg30 });
  assert.ok(p00Early >= at(23, 57, 0) && p00Early < at(0, 0, 1), `00:00 档应允许向前微调到 23:57–23:59，实际 ${new Date(p00Early).toISOString()}`);
  assert.ok(p00Late > at(0, 0, 1) && p00Late <= at(0, 3, 1), `00:00 档应允许向后微调到 00:01–00:03，实际 ${new Date(p00Late).toISOString()}`);

  // 4) 跨午夜 + 45 分钟步长：23:45 下一档应直接是次日 00:30（不重置到 00:00 撞车）
  const cfg45 = { startHour: 17, endHour: 12, stepMin: 45 };
  const plan45 = buildSchedulePlan({ nowTs: at(22, 0), days: 2, config: cfg45 });
  assert.deepEqual(plan45.groups[0].slots.map((s) => s.label), ['22:15', '23:00', '23:45']);
  assert.equal(plan45.groups[1].slots[0].label, '00:30', '45 分钟步长跨零点后首档应为 00:30 而非 00:00');
});
