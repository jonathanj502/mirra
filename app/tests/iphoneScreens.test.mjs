import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import fixture from './iphone/fixtures.cjs';
import validators from '../scripts/production-config.cjs';

test('the native captures use only fictional history and a valid passage offset', async () => {
  for (const date of ['2027-01-04T00:02Z', '2027-01-08T15:43Z', '2027-01-10T20:00Z']) {
    const { respond } = fixture.fixtures(Date.parse(date));
    const history = await (await respond(fixture.API + '/debriefs?limit=25')).json();
    assert.equal(history.length, 3);
    assert.ok(history.every(card => !('transcript' in card)));
    const results = await (await respond(fixture.API + '/debriefs/search', {
      method: 'POST', body: JSON.stringify({ query: 'team', source: 'all' }),
    })).json();
    assert.deepEqual(results.items.map(item => item.source), ['transcript', 'title', 'transcript']);
    const hit = results.items[0];
    const detail = await (await respond(fixture.API + '/debriefs/' + hit.id)).json();
    assert.equal(detail.transcript.slice(hit.passage, hit.passage + hit.match_length), 'team');
    const reply = await respond(fixture.API + '/reflect', {
      method: 'POST', body: JSON.stringify({ conversation_id: detail.id, prompt: 'Help me practice a follow-up' }),
    });
    assert.match((await reply.json()).reply, /saved a seat/);
    assert.equal((await respond(fixture.API + '/reflect', { method: 'POST', body: '{}' })).status, 400);
    const { weeks: [week] } = await (await respond(fixture.API + '/analytics/progress')).json();
    assert.equal(week.talk_listen_percent, 42);
    assert.equal(week.average_questions, 4.3);
    assert.deepEqual(week.wins, history.map(item => item.observation));
    assert.deepEqual(week.nudges, history.map(item => item.pattern_to_reduce));
    assert.equal(week.daily_minutes.length, 7);
    assert.equal(week.daily_minutes.reduce((a, b) => a + b), week.total_minutes);
    assert.equal(week.daily_questions.reduce((a, b) => a + b), week.total_questions);
  }
});

test('simulator data cannot be used as a production bundle or send uploads', async () => {
  const { respond } = fixture.fixtures(Date.now());
  for (const [url, method] of [['https://other.invalid/debriefs', 'GET'], [fixture.API + '/recordings', 'POST'],
    [fixture.API + '/debriefs', 'DELETE'], [fixture.AUTH + '/auth/v1/token', 'POST']]) {
    assert.equal((await respond(url, { method })).status, 503);
  }
  assert.throws(() => validators.verifyBundle(Buffer.from(fixture.MARKER), {}), /Simulator fixtures/);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).main, 'entry.js');
  const entry = readFileSync(new URL('../entry.js', import.meta.url), 'utf8');
  assert.deepEqual(entry.split(/\r?\n/).filter(line => line && !line.startsWith('//')), [
    "import './src/auth/webCallback';", "import 'expo-router/entry';",
  ]);
});
