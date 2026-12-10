import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDiscovery } from './discovery.js';

const cover = { uri: 'tos-cn-v-2774c002/cover', urls: ['https://p3-luna.douyinpic.com/img/'], template_prefix: 'tplv-b829550vbb' };
const card = (id, type = 'radio') => ({ type: type === 'radio' ? 'discover_radio' : 'discover_playlist', inner_block_id: String(id),
  resources: [{ type, resource_id: String(id), style: { title: '音乐 ' + id, cover_url_list: [cover],
    link: 'luna://luna.com/play_source?flow_type=1&trigger_info=fixture' } }] });
function setup(handler) {
  const calls = [];
  let epoch = 0;
  const api = createDiscovery({ request: async (path, body) => { calls.push({ path, body }); return handler(path, body); },
    image: value => value?.uri ? value.urls[0] + value.uri : value || '',
    song: value => ({ id: String(value.id), duration: value.duration || 0, album: { imageUrl: value.album?.url_cover || '' } }),
    fail: message => new Error(message), revision: () => epoch });
  return { api, calls, switchAccount: () => epoch++ };
}
const tracks = id => ({ items: [{ entity: { track_wrapper: { track: { id, duration: 180000, album: { url_cover: 'https://p3-luna.douyinpic.com/song.jpg' } } } } }] });

test('discovery retains actual mixed cards, exposure selectors and replayable continuation', async () => {
  const handler = (path, body) => {
    if (path === '/luna/discover') return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card('7713899103902269491'), card('7123456789012345678', 'playlist')] }] };
    if (path.endsWith('/mix')) {
      assert.deepEqual(body.exposure_radio_list, ['7713899103902269491', '7123456789012345678']);
      return { inner_block: [card('7713899103902269491'), card('32')], has_more: true };
    }
    assert.equal(path, '/luna/feed/radio/tracks');
    assert.equal(body.flow_type, 1); assert.equal(body.trigger_info, 'fixture');
    assert.equal(body.radio_id, '7713899103902269491');
    return { ...tracks('100'), has_more: false };
  };
  const { api, calls } = setup(handler);
  const first = await api.browse({ page: 'recommended' });
  assert.equal(first.sections[0].playlists[0].id, '7123456789012345678');
  assert.match(first.sections[0].links[0].imageUrl, /tos-cn-v/);
  const page = first.sections[0].morePage;
  const [next, same] = await Promise.all([api.browse({ page }), api.browse({ page })]);
  assert.deepEqual(next, same); assert.equal(next.sections[0].links.length, 1);
  assert.equal(calls.filter(c => c.path.endsWith('/mix')).length, 1);
  const radio = await api.browse({ page: first.sections[0].links[0].page });
  assert.equal(radio.sections[0].tracks[0].id, '100');
  const restarted = setup(handler).api;
  assert.equal((await restarted.browse({ page })).sections[0].links.length, 1);
  assert.equal((await restarted.browse({ page: first.sections[0].links[0].page })).sections[0].tracks[0].id, '100');
});

test('continuation failure retries the same state and repeated exposure ends paging', async () => {
  let failed = false;
  const { api } = setup(path => {
    if (path === '/luna/discover') return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
    if (!failed) { failed = true; throw Error('offline'); }
    return { inner_block: [card(1)], has_more: true };
  });
  const first = await api.browse({ page: 'recommended' });
  const page = first.sections[0].morePage;
  await assert.rejects(api.browse({ page }), /offline/);
  const next = await api.browse({ page });
  assert.equal(next.sections[0].morePage, undefined);
  assert.equal(next.sections[0].links.length, 0);
});

test('all official modes and recommendation artwork survive while first play reuses the preview batch', async () => {
  const { api, calls } = setup((path, body) => {
    if (path === '/luna/feed/mode') return { feed_mode_block: [{ title: '场景音乐', feed_mode: Array.from({ length: 45 }, (_, id) => ({
      type: 'scene_mode', text: '模式 ' + id, url_info: cover, entity: { feed_scene_mode: { scene_mode_id: id } } })) }] };
    if (path === '/luna/discover') return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
    assert.equal(path, '/luna/feed/song-tab');
    return tracks(body.feed_preference?.preference_mode === 'fresh' ? '3' : body.feed_preference?.preference_mode === 'familiar' ? '2' : '1');
  });
  const modes = await api.browse({ page: 'scene-modes' });
  assert.equal(modes.sections[0].stations.length, 45);
  const stations = await api.stations();
  assert.ok(stations.every(s => s.imageUrl.endsWith('song.jpg')));
  const before = calls.length;
  assert.equal((await api.stationNext('recommendations'))[0].id, '1');
  assert.equal(calls.length, before);
  await api.stationNext('recommendations');
  assert.equal(calls.at(-1).body.feed_counts.mix_session_count, 2);
  assert.equal(calls.at(-1).body.played_media[0].played_mills, -1);
});

test('home isolates a failed section and public continuation survives a runtime reset', async () => {
  const state = setup(path => {
    if (path === '/luna/feed/song-tab') throw Error('recommendation outage');
    if (path.endsWith('/mix')) return { inner_block: [card(2)], has_more: false };
    return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
  });
  const home = await state.api.home();
  assert.equal(home.sections[0].links.length, 1);
  assert.match(home.sections[1].empty, /recommendation outage/);
  const first = await state.api.browse({ page: 'recommended' });
  state.switchAccount();
  assert.equal((await state.api.browse({ page: first.sections[0].morePage })).sections[0].links.length, 1);
  await assert.rejects(state.api.browse({ page: 'discovery:more:%7B%7D' }), /参数无效/);
});

test('standalone plugin decodes int64 IDs and complete cover transforms from a real-shaped response', async () => {
  const saved = globalThis.fetch;
  const savedHost = globalThis.host;
  globalThis.host = { storage: { get: () => null }, crypto: { md5: text => createHash('md5').update(text).digest('hex') } };
  globalThis.fetch = async address => {
    const path = new URL(address).pathname;
    if (path === '/luna/pc/discover') return new Response('{"blocks":[{"type":"discover_playlist_mix","inner_block":[{"type":"discover_radio","inner_block_id":7713899103902269491,"resources":[{"type":"radio","resource_id":7713899103902269491,"style":{"title":"真实卡片","cover_url_list":[' + JSON.stringify(cover) + ']}}]}]}]}');
    return new Response('{}');
  };
  try {
    const plugin = await import('./index.js?discovery-regression');
    const result = await plugin.browse({ page: 'recommended' });
    const link = result.sections[0].links[0];
    assert.match(link.page, /7713899103902269491/);
    assert.equal(link.imageUrl, cover.urls[0] + cover.uri + '~tplv-b829550vbb-resize:240:240.png');
  } finally { globalThis.fetch = saved; globalThis.host = savedHost; }
});

test('home ends in three playable recommendations and scene modes never reuse discovery content', async () => {
  const { api, calls } = setup((path, body) => {
    if (path === '/luna/discover') return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
    if (path === '/luna/feed/mode') return { feed_mode_block: [
      { title: '场景', feed_mode: [1, 2, 1].map(id => ({ type: 'scene_mode', text: '场景 ' + id, entity: { feed_scene_mode: { scene_mode_id: id } } })) },
    ] };
    assert.equal(path, '/luna/feed/song-tab');
    return tracks(body.feed_preference?.preference_mode === 'fresh' ? '3' : body.feed_preference?.preference_mode === 'familiar' ? '2' : '1');
  });
  const home = await api.home();
  assert.equal(home.sections.length, 2);
  assert.equal(home.sections[0].links[0].title, '音乐 1');
  const preview = home.sections.at(-1).stations;
  assert.equal(preview.length, 3);
  assert.equal(calls.filter(call => call.path === '/luna/feed/mode').length, 0);
  const before = calls.length;
  for (let n = 0; n < preview.length; n++) assert.equal((await api.stationNext(preview[n].id))[0].id, String(n + 1));
  assert.equal(calls.length, before);
  for (const page of ['listening-modes', 'scene-modes']) {
    const result = await api.browse({ page });
    assert.deepEqual(result.sections[0].stations.map(station => station.id), ['scene:1', 'scene:2']);
    assert.ok(result.sections.every(section => !section.links && !section.playlists));
  }
  await api.stationNext('scene:2');
  assert.deepEqual(calls.at(-1).body.feed_preference, { scene_mode_id: 2 });
});

test('recommendation failures remain visible and retry uses the first batch rather than empty cards', async () => {
  let offline = true;
  const { api, calls } = setup(() => {
    if (offline) throw Error('recommendation network failure');
    return tracks('5');
  });
  await assert.rejects(api.stations(), /recommendation network failure/);
  offline = false;
  const rows = await api.stations();
  assert.ok(rows.every(row => row.imageUrl));
  assert.ok(calls.every(call => call.body.feed_counts.mix_session_count === 1));
  assert.equal((await api.stationNext(rows[0].id))[0].id, '5');
});

test('successful batches carry the last offered tracks, preserve retry counts and stop at an exhausted feed', async () => {
  let attempt = 0;
  const { api, calls } = setup(() => {
    if (++attempt === 2) throw Error('temporary');
    return { ...tracks(String(attempt)), has_more: attempt < 4 };
  });
  await api.stationNext('recommendations');
  await assert.rejects(api.stationNext('recommendations'), /temporary/);
  await api.stationNext('recommendations');
  assert.equal(calls[1].body.feed_counts.mix_session_count, 2);
  assert.equal(calls[2].body.feed_counts.mix_session_count, 2);
  await api.stationNext('recommendations');
  assert.deepEqual(calls.at(-1).body.played_media.map(track => track.media_id), ['1', '3']);
  assert.ok(calls.at(-1).body.played_media.every(track => track.played_mills === -1));
  const count = calls.length;
  assert.deepEqual(await api.stationNext('recommendations'), []);
  assert.equal(calls.length, count);
});

test('late recommendation previews after an account change never become the new account batch', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let wait = true;
  const state = setup(async () => { if (wait) await gate; return tracks(wait ? '1' : '2'); });
  const pending = state.api.stations();
  state.switchAccount();
  release();
  await assert.rejects(pending, /账号已切换/);
  wait = false;
  await state.api.stations();
  assert.equal((await state.api.stationNext('recommendations'))[0].id, '2');
});

test('PC discovery and all feeds carry the account device, digest and actual preference; first use survives reload', async () => {
  const savedFetch = globalThis.fetch, savedHost = globalThis.host;
  const data = new Map([
    ['qishuiDevice', { version: 1, id: '1234567890123456', install: '123456789012345' }],
    ['qishuiAccount', { version: 1, id: '99', active: true, cookies: [{ name: 'sessionid', value: 'synthetic-session', domain: 'api.qishui.com', path: '/' }] }],
  ]);
  const calls = [];
  globalThis.host = { storage: { get: key => data.get(key), set: (key, value) => data.set(key, value) },
    crypto: { md5: text => createHash('md5').update(text).digest('hex') } };
  globalThis.fetch = async (address, options) => {
    const url = new URL(address), body = JSON.parse(options.body);
    assert.equal(url.origin, 'https://api.qishui.com');
    assert.equal(url.searchParams.get('device_id'), '1234567890123456');
    assert.equal(url.searchParams.get('fp'), '1234567890123456');
    assert.equal(url.searchParams.get('iid'), '123456789012345');
    assert.equal(url.searchParams.get('app_name'), 'luna_pc');
    assert.equal(url.searchParams.get('version_code'), '30070000');
    assert.equal(options.headers['X-SS-STUB'], createHash('md5').update(options.body).digest('hex').toUpperCase());
    assert.equal(options.headers.Cookie, 'sessionid=synthetic-session');
    assert.equal(options.headers['User-Agent'], 'LunaPC/3.7.0(452316191)');
    calls.push({ path: url.pathname, body });
    let reply;
    if (url.pathname === '/luna/pc/discover') reply = { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
    else if (url.pathname === '/luna/pc/discover/mix') reply = { inner_block: [card(2)], has_more: false };
    else if (url.pathname === '/luna/pc/feed/mode') reply = { feed_mode_block: [{ title: '场景', feed_mode: [{ type: 'scene_mode', text: 'Chill', entity: { feed_scene_mode: { scene_mode_id: 3 } } }] }] };
    else if (url.pathname === '/luna/pc/feed/radio/tracks') { assert.equal(body.radio_id, '1'); reply = { ...tracks('9'), has_more: false }; }
    else {
      assert.equal(url.pathname, '/luna/pc/feed/song-tab');
      const preference = body.feed_preference;
      reply = tracks(preference?.scene_mode_id ? '4' : preference?.preference_mode === 'familiar' ? '2' : preference?.preference_mode === 'fresh' ? '3' : '1');
    }
    return new Response(JSON.stringify(reply));
  };
  try {
    const plugin = await import('./index.js?pc-discovery-account');
    const page = await plugin.browse({ page: 'recommended' });
    await plugin.browse({ page: page.sections[0].morePage });
    await plugin.browse({ page: page.sections[0].links[0].page });
    await plugin.browse({ page: 'scene-modes' });
    const home = await plugin.home();
    assert.equal(home.sections.at(-1).stations.length, 3);
    const before = calls.length;
    for (const [id, track] of [['recommendations', '1'], ['preference:familiar', '2'], ['preference:fresh', '3'], ['scene:3', '4']]) {
      assert.equal((await plugin.stationNext({ id }))[0].id, track);
    }
    assert.equal(calls.length, before + 1);
    const first = calls.find(call => call.path.endsWith('/song-tab') && !call.body.feed_preference);
    assert.equal(first.body.is_did_first_request, true);
    assert.ok(first.body.did_first_use_time > 0);
    const restarted = await import('./index.js?pc-discovery-reloaded');
    await restarted.stationNext({ id: 'recommendations' });
    assert.equal(calls.at(-1).body.is_did_first_request, false);
    assert.equal(calls.at(-1).body.did_first_use_time, first.body.did_first_use_time);
  } finally { globalThis.fetch = savedFetch; globalThis.host = savedHost; }
});

// 重现旧客户端已保存的栏目选择；顺序与新增栏目默认关闭的语义来自两端宿主合同。
test('legacy discovery selection still reaches actual recommendations instead of duplicating scene content', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(new URL('./plugin.json', import.meta.url), 'utf8'));
  const saved = { order: ['liked', 'recommended', 'categories'], enabled: { liked: true, recommended: true, categories: true } };
  const declared = new Map(manifest.discovery.map(section => [section.id, section]));
  const enabled = saved.order.filter(id => saved.enabled[id] && declared.has(id)).map(id => declared.get(id));
  const { api, calls } = setup((path, body) => {
    if (path === '/luna/discover') return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
    assert.equal(path, '/luna/feed/song-tab');
    return tracks(body.feed_preference?.preference_mode === 'familiar' ? '2' : body.feed_preference?.preference_mode === 'fresh' ? '3' : '1');
  });
  const results = [];
  for (const section of enabled) {
    if (section.page) results.push(await api.browse({ page: section.page }));
    else if (section.builtin === 'stations') results.push({ stations: await api.stations() });
  }
  assert.equal(results[0].sections[0].links.length, 1);
  assert.deepEqual(await Promise.all(results.at(-1).stations.map(async station => (await api.stationNext(station.id))[0].id)), ['1', '2', '3']);
  assert.equal(calls.filter(call => call.path === '/luna/feed/mode').length, 0);
});
