import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as one from '@/app/api/corrections/[id]/route';
import * as corrections from '@/app/api/corrections/route';
import * as entryById from '@/app/api/entries/[id]/route';
import * as entries from '@/app/api/entries/route';
import * as me from '@/app/api/me/export/route';
import * as journal from '@/app/api/export/journal/route';
import * as periods from '@/app/api/periods/route';
import * as timer from '@/app/api/timer/route';
import { correctionText, listCorrections } from '@/lib/correction-store';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let owner: string, u: string;
const at = (time: string, day = '2026-12-01') => `${day}T${time}:00.000Z`; // Vienna is one hour ahead
beforeAll(async () => {
  vi.useFakeTimers({ now: new Date(at('17:00')), toFake: ['Date'] });
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  vi.setSystemTime(new Date(at('17:00')));
  u = await b.addUser('employee', 'Lukas Eigen', { trackingStart: '2026-11-01', startDate: '2026-11-01' });
  await b.as(u);
});

const rows = async () => (await b.db.query<{ id: string; break_minutes: number; breaks: unknown }>(`select id, break_minutes, breaks from zt_time_entries where user_id = $1 and deleted_at is null order by start_at`, [u])).rows;
const act = async (action: string, time: string, more: object = {}) => {
  const r = await b.call(timer.POST, { body: { action, at: at(time), ...more } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const book = (more: object = {}) => b.call(entries.POST, { body: { date: '2026-12-01', start: '08:00', end: '16:30', ...more } });
const patch = (id: string, body: object) => b.call(entryById.PATCH, { method: 'PATCH', params: { id }, body });

describe('breaks on the clock', () => {
  it('are kept with beginning and end', async () => {
    await act('start', '07:00');
    await act('break_start', '09:00');
    await act('break_end', '09:10');
    await act('break_start', '11:00');
    await act('break_end', '11:30');
    await act('stop', '15:30');
    expect(await rows()).toMatchObject([{ break_minutes: 40, breaks: [{ start: at('09:00'), end: at('09:10') }, { start: at('11:00'), end: at('11:30') }] }]);
  });
  it('one that still runs ends with the clock', async () => {
    await act('start', '07:00');
    await act('break_start', '15:00');
    await act('stop', '15:30');
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: [{ start: at('15:00'), end: at('15:30') }] }]);
  });
  it('after the end that the person names do not count', async () => {
    await act('start', '06:00');
    await act('break_start', '10:00');
    await act('break_end', '10:30');
    await act('break_start', '15:00');
    await act('break_end', '15:20');
    await act('stop', '16:00', { endedAt: at('14:00') });
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: [{ start: at('10:00'), end: at('10:30') }] }]);
  });
  it('taken before their times were kept count with their length only', async () => {
    await act('start', '07:00');
    await b.db.query(`update zt_timers set break_minutes = 20 where user_id = $1`, [u]);
    await act('break_start', '11:00');
    await act('break_end', '11:30');
    await act('stop', '15:30');
    expect(await rows()).toMatchObject([{ break_minutes: 50, breaks: null }]);
  });
});

describe('clocks that do not agree', () => {
  const act2 = async (action: string, time: string) => expect((await b.call(timer.POST, { body: { action, at: `2026-12-01T${time}.000Z` } })).status).toBe(200);
  it('times and length say the same, whatever the seconds', async () => {
    for (const [a, t] of [['start', '07:00:40'], ['break_start', '11:00:20'], ['break_end', '11:15:55'], ['break_start', '13:00:10'], ['break_end', '13:15:50'], ['stop', '15:30:00']]) await act2(a, t);
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: [{ start: at('11:00'), end: at('11:15') }, { start: at('13:00'), end: at('13:15') }] }]);
  });
  it('a clock that was nothing but a break keeps its time', async () => {
    for (const [a, t] of [['start', '07:00:50'], ['break_start', '07:00:55'], ['stop', '07:30:05']]) await act2(a, t);
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: [{ start: at('07:00'), end: at('07:30') }] }]);
  });
  it('many short breaks stay editable', async () => {
    await act('start', '07:00');
    const minute = (m: number) => `${String(8 + Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    for (let i = 0; i < 9; i++) {
      await act('break_start', minute(i * 10));
      await act('break_end', minute(i * 10 + 2));
    }
    await act('stop', '12:00');
    const [row] = await rows();
    const list = (row.breaks as Array<{ start: string; end: string }>).map((x) => ({ start: `${String(+x.start.slice(11, 13) + 1).padStart(2, '0')}${x.start.slice(13, 16)}`, end: `${String(+x.end.slice(11, 13) + 1).padStart(2, '0')}${x.end.slice(13, 16)}` }));
    expect(list).toHaveLength(9);
    expect((await patch(row.id, { start: '08:00', end: '13:00', breakMinutes: row.break_minutes, breaks: list, note: 'Lager' })).status).toBe(200);
    expect((await rows())[0].breaks).toHaveLength(9);
  });
  it('a break begins neither before the work nor during the one before', async () => {
    for (const [a, t] of [['start', '07:00:00'], ['break_start', '06:30:00'], ['break_end', '07:10:00'], ['break_start', '07:05:00'], ['break_end', '07:20:00'], ['stop', '12:00:00']]) await act2(a, t);
    expect(await rows()).toMatchObject([{ break_minutes: 20, breaks: [{ start: at('07:00'), end: at('07:10') }, { start: at('07:10'), end: at('07:20') }] }]);
  });
});

describe('breaks entered by hand', () => {
  it('set the length themselves', async () => {
    const r = await book({ breakMinutes: 5, breaks: [{ start: '14:00', end: '14:15' }, { start: '12:00', end: '12:30' }] });
    expect(r.status).toBe(201);
    expect(await rows()).toMatchObject([{ break_minutes: 45, breaks: [{ start: at('11:00'), end: at('11:30') }, { start: at('13:00'), end: at('13:15') }] }]);
  });
  it('belong to the next day after midnight', async () => {
    await book({ date: '2026-11-30', start: '22:00', end: '06:00', breaks: [{ start: '23:50', end: '00:10' }, { start: '02:00', end: '02:30' }] });
    expect(await rows()).toMatchObject([{ break_minutes: 50, breaks: [{ start: at('22:50', '2026-11-30'), end: at('23:10', '2026-11-30') }, { start: at('01:00'), end: at('01:30') }] }]);
  });
  it.each([
    [[{ start: '07:00', end: '07:30' }], 'Die Pause 07:00–07:30 liegt nicht zwischen Beginn und Ende.'],
    [[{ start: '16:15', end: '16:45' }], 'Die Pause 16:15–16:45 liegt nicht zwischen Beginn und Ende.'],
    [[{ start: '12:00', end: '12:00' }], 'Die Pause 12:00–12:00 hat keine Dauer.'],
    [[{ start: '12:00', end: '12:30' }, { start: '12:20', end: '12:40' }], 'Die Pausen 12:00–12:30 und 12:20–12:40 überschneiden sich.'],
  ])('refuses %j', async (breaks, message) => {
    const r = await book({ breaks });
    expect([r.status, r.body.error]).toEqual([400, message]);
    expect(await rows()).toEqual([]);
  });
  it('only a length is still possible', async () => {
    await book({ breakMinutes: 30 });
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: null }]);
  });
});

describe('changing a booking', () => {
  const clocked = async () => {
    await act('start', '07:00');
    await b.db.query(`update zt_timers set break_minutes = 31, breaks = $2 where user_id = $1`, [u, JSON.stringify([{ start: '2026-12-01T11:00:20.000Z', end: '2026-12-01T11:30:55.000Z' }])]);
    await act('stop', '15:30');
    return (await rows())[0];
  };
  it('keeps breaks to the second when the form sends them back unchanged', async () => {
    const before = await clocked();
    expect((await patch(before.id, { start: '08:00', end: '16:30', breakMinutes: 31, breaks: [{ start: '12:00', end: '12:30' }], note: 'Lager' })).status).toBe(200);
    expect(await rows()).toEqual([before]);
  });
  it('keeps them when only something else is sent, and when the new times leave room', async () => {
    const { body } = await book({ breaks: [{ start: '12:00', end: '12:30' }] });
    const [before] = await rows();
    await patch(body.entry.id, { note: 'Lager' });
    await patch(body.entry.id, { start: '07:00', end: '15:00', breakMinutes: 30 });
    expect(await rows()).toEqual([before]);
  });
  it('forgets the times when they no longer fit or another length is sent', async () => {
    const { body } = await book({ breaks: [{ start: '12:00', end: '12:30' }] });
    await patch(body.entry.id, { start: '13:00', end: '18:00' });
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: null }]);
    await patch(body.entry.id, { start: '08:00', end: '16:30', breaks: [{ start: '12:00', end: '12:30' }] });
    await patch(body.entry.id, { breakMinutes: 45 });
    expect(await rows()).toMatchObject([{ break_minutes: 45, breaks: null }]);
  });
  it('can change them, take them away and turn to a duration', async () => {
    const { body } = await book({ breaks: [{ start: '12:00', end: '12:30' }] });
    await patch(body.entry.id, { breaks: [{ start: '13:00', end: '13:45' }] });
    expect(await rows()).toMatchObject([{ break_minutes: 45, breaks: [{ start: at('12:00'), end: at('12:45') }] }]);
    await patch(body.entry.id, { breaks: null, breakMinutes: 0 });
    expect(await rows()).toMatchObject([{ break_minutes: 0, breaks: null }]);
    await patch(body.entry.id, { breaks: [{ start: '13:00', end: '13:45' }] });
    await patch(body.entry.id, { start: null, end: null, durationMinutes: 400, breakMinutes: 0, breaks: null });
    expect(await rows()).toMatchObject([{ break_minutes: 0, breaks: null }]);
  });
});

describe('times that do not match the booking', () => {
  it('count as not known when a version without them changed it', async () => {
    const id = (await book({ breaks: [{ start: '12:00', end: '12:30' }] })).body.entry.id;
    const { getEntry, listEntries } = await import('@/lib/repo');
    expect((await getEntry(b.db, b.orgId, id))!.breaks).toHaveLength(1);
    await b.db.query(`update zt_time_entries set break_minutes = 15 where id = $1`, [id]);
    expect((await getEntry(b.db, b.orgId, id))!).toMatchObject({ break_minutes: 15, breaks: null });
    await b.db.query(`update zt_time_entries set break_minutes = 30, start_at = $2 where id = $1`, [id, at('12:00')]);
    expect((await listEntries(b.db, b.orgId, u, '2026-12-01', '2026-12-01'))[0]).toMatchObject({ break_minutes: 30, breaks: null });
  });
  it('the personal copy of the data does not show them either', async () => {
    const id = (await book({ breaks: [{ start: '12:00', end: '12:30' }] })).body.entry.id;
    const own = async () => (await b.call(me.GET, { url: '/api/me/export?format=json' })).body.time_entries[0];
    expect((await own()).breaks).toHaveLength(1);
    await b.db.query(`update zt_time_entries set break_minutes = 10 where id = $1`, [id]);
    expect(await own()).toMatchObject({ break_minutes: 10, breaks: null });
  });
  it('a break in the night in autumn is as long as the clock on the wall says', async () => {
    vi.setSystemTime(new Date('2026-10-26T12:00:00Z'));
    for (const [start, end, minutes] of [['01:30', '02:00', 30], ['01:50', '02:20', 30], ['02:10', '02:40', 30], ['02:50', '03:10', 20]] as const) {
      const r = await b.call(entries.POST, { body: { date: '2026-10-24', start: '22:00', end: '06:00', breaks: [{ start, end }] } });
      expect(r.body.entry.break_minutes, start).toBe(minutes);
      await b.db.query(`delete from zt_time_entries where user_id = $1`, [u]);
    }
  });
  it('the second 02:10 of the night in autumn stays the second', async () => {
    const breaks = [{ start: '2026-10-25T00:10:00.000Z', end: '2026-10-25T00:40:00.000Z' }];
    const { rows: r } = await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, breaks) values ($1,$2,'2026-10-24','2026-10-24T20:00:00Z','2026-10-25T05:00:00Z',30,$3) returning id`, [b.orgId, u, JSON.stringify(breaks)]);
    const p = await patch(r[0].id, { start: '22:00', end: '06:30', breakMinutes: 30, breaks: [{ start: '02:10', end: '02:40' }] });
    expect(p.body.entry).toMatchObject({ breaks, end_at: '2026-10-25T05:30:00.000Z' });
  });
});

describe('closed months', () => {
  const period = async (who: string, action: string, more: object = {}) => {
    await b.as(who);
    expect((await b.call(periods.POST, { body: { action, gapsSeen: true, year: 2026, month: 11, ...more } })).status).toBe(200);
  };
  const NOVEMBER = { date: '2026-11-03', start: '08:00', end: '16:30' };
  const ask = async (entry: object, targetId: string) => {
    await b.as(u);
    return b.call(corrections.POST, { body: { action: 'entry_update', targetId, reason: 'Pause war später', entry: { ...NOVEMBER, ...entry } } });
  };

  it('another time of the same break is a change after the confirmation', async () => {
    const { body } = await book({ ...NOVEMBER, breaks: [{ start: '12:00', end: '12:30' }] });
    await period(u, 'submit', { note: 'fertig' });
    await b.as(owner);
    const read = async () => evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 11);
    expect((await read()).changedAfterSubmission).toBe(false);
    expect((await patch(body.entry.id, { breaks: [{ start: '13:00', end: '13:30' }] })).status).toBe(200);
    expect(await read()).toMatchObject({ changedAfterSubmission: true, recalculatedAfterSubmission: false });
  });

  it('a request with new times is checked with its breaks, so that it can be taken over', async () => {
    const { body } = await book({ ...NOVEMBER, breaks: [{ start: '12:00', end: '12:30' }] });
    await period(u, 'submit', { note: 'fertig' });
    await period(owner, 'approve', { userId: u });
    const same = { breakMinutes: 30, breaks: [{ start: '12:00', end: '12:30' }] };
    expect((await ask({ ...same, end: '12:00' }, body.entry.id)).body.error).toBe('Die Pause 12:00–12:30 liegt nicht zwischen Beginn und Ende.');
    // only the length: the old time of the break does not fit any more
    expect((await ask({ breakMinutes: 30, start: '13:00', end: '18:00' }, body.entry.id)).status).toBe(201);
    const [row] = await listCorrections(b.db, b.orgId, [u]);
    await b.as(owner);
    expect((await b.call(one.PATCH, { method: 'PATCH', params: { id: row.id }, body: { decision: 'apply' } })).status).toBe(200);
    expect(await rows()).toMatchObject([{ break_minutes: 30, breaks: null }]);
  });

  it('a request can move a break, and the record shows it', async () => {
    const { body } = await book({ ...NOVEMBER, breaks: [{ start: '12:00', end: '12:30' }] });
    const id = body.entry.id;
    await period(u, 'submit', { note: 'fertig' });
    await period(owner, 'approve', { userId: u });
    // nothing new: with the times, and from a device that sends only the length
    expect((await ask({ breakMinutes: 30, breaks: [{ start: '12:00', end: '12:30' }] }, id)).body.error).toBe('Bitte zuerst etwas ändern.');
    expect((await ask({ breakMinutes: 30 }, id)).body.error).toBe('Bitte zuerst etwas ändern.');
    expect((await ask({ breaks: [{ start: '18:00', end: '18:30' }] }, id)).status).toBe(400);
    expect((await ask({ breaks: [{ start: '13:00', end: '13:45' }] }, id)).status).toBe(201);
    const [row] = await listCorrections(b.db, b.orgId, [u]);
    expect(correctionText(row)).toBe('Buchung 3.11.2026 (08:00 – 16:30): Pause 13:00–13:45 statt 12:00–12:30');
    await b.as(owner);
    expect((await b.call(one.PATCH, { method: 'PATCH', params: { id: row.id }, body: { decision: 'apply' } })).status).toBe(200);
    expect(await rows()).toMatchObject([{ break_minutes: 45, breaks: [{ start: at('12:00', '2026-11-03'), end: at('12:45', '2026-11-03') }] }]);
    const pdf = await pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=11&userId=${u}` })).res.arrayBuffer()));
    expect(pdf).toContain('Pause 13:00–13:45');
  });
});
