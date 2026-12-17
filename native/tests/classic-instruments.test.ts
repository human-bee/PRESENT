import assert from 'node:assert/strict';
import test from 'node:test';
import { classicLibrary } from '../shared/classic-catalog';
import { resolveVoiceCanvas } from '../src/voice/canvas-tool';
import { roomAction, roomApps } from '../shared/room-apps';
import { getForecast, runRoomAction } from '../server/mcp/providers';
import { studioModels, type StudioModel } from '../shared/studio';
import { studioBytes } from '../server/instruments';

test('every Classic entry has a stable voice route and a unique ID', () => {
  assert.equal(classicLibrary.length, 25);
  assert.equal(new Set(classicLibrary.map(([key]) => key)).size, 25);
  for (const [instrument] of classicLibrary) {
    assert.deepEqual(resolveVoiceCanvas({ action: 'instrument', instrument }, null), {
      name: 'open_instrument',
      args: { instrument },
    });
  }
  assert.throws(() => resolveVoiceCanvas({ action: 'instrument', instrument: 'unknown' }, null));
});
test('weather uses the requested unit, city, daily values and wind', async () => {
  const urls: string[] = [];
  const result = await getForecast(
    { location: 'Portland, Oregon', days: 3, unit: 'fahrenheit' },
    new AbortController().signal,
    async (url) => {
      urls.push(String(url));
      return Response.json(
        urls.length === 1
          ? {
              results: [
                { name: 'Portland', admin1: 'Maine', latitude: 43, longitude: -70 },
                { name: 'Portland', admin1: 'Oregon', latitude: 45, longitude: -122 },
              ],
            }
          : {
              daily: {
                time: ['2026-12-11'],
                temperature_2m_min: [32],
                temperature_2m_max: [43],
                weather_code: [61],
                precipitation_probability_max: [70],
                wind_speed_10m_max: [9],
                wind_direction_10m_dominant: [270],
              },
            },
      );
    },
  );
  assert.equal(result.place, 'Portland, Oregon');
  assert.equal(result.periods[0].direction, 'W');
  assert.match(urls[1], /latitude=45/);
  assert.match(urls[1], /temperature_unit=fahrenheit/);
  assert.ok(roomApps.weather.state.safeParse({ latest: result }).success);
  assert.equal(roomAction('video_search', 'get_forecast'), undefined);
});
test('research discards unsafe links and a search app cannot call another action', async () => {
  const rows = await runRoomAction(
    'search_sources',
    { query: 'evidence' },
    new AbortController().signal,
    async () => ({
      answer: 'Summary',
      sources: [
        { id: '1', title: 'Good', url: 'https://example.org/' },
        { id: '2', title: 'Bad', url: 'javascript:void(0)' },
      ],
    }),
  );
  const action = roomAction('research', 'search_sources');
  assert.ok('sources' in rows);
  assert.deepEqual(rows.sources, [{ title: 'Good', url: 'https://example.org/' }]);
  assert.ok(roomApps.research.state.safeParse(action?.patch('person', rows)).success);
  assert.equal(roomAction('research', 'review_linear'), undefined);
  await assert.rejects(
    runRoomAction('embed_video', { url: 'https://example.org' }, new AbortController().signal),
  );
});
test('configured studio providers send the selected model with one bounded generation request', async () => {
  const bytes = Buffer.from('test').toString('base64');
  for (const model of Object.keys(studioModels) as StudioModel[]) {
    let calls = 0;
    const data = await studioBytes(
      {
        roomId: 'a'.repeat(32),
        id: 'studio',
        requestId: crypto.randomUUID(),
        model,
        prompt: 'Blue kite',
        resolution: '1K',
        quality: 'low',
        style: '',
        ratio: '1:1',
        grounding: false,
      },
      'fixture',
      new AbortController().signal,
      async (url, init) => {
        calls++;
        assert.equal(init?.method, 'POST');
        const input = JSON.parse(String(init?.body));
        assert.ok(String(url).includes(model) || input.model === model);
        assert.equal(String(url).includes('fixture'), false);
        return Response.json({
          data: [{ b64_json: bytes }],
          images: [{ url: 'data:image/png;base64,' + bytes }],
          candidates: [{ content: { parts: [{ inlineData: { data: bytes } }] } }],
        });
      },
    );
    assert.equal(calls, 1);
    assert.equal(data.toString(), 'test');
  }
});
