import test from 'node:test';
import assert from 'node:assert/strict';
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
    if (path === '/luna/feed/mode') throw Error('mode outage');
    if (path.endsWith('/mix')) return { inner_block: [card(2)], has_more: false };
    return { blocks: [{ type: 'discover_playlist_mix', inner_block: [card(1)] }] };
  });
  const home = await state.api.home();
  assert.equal(home.sections[0].links.length, 1);
  assert.match(home.sections[1].empty, /mode outage/);
  const first = await state.api.browse({ page: 'recommended' });
  state.switchAccount();
  assert.equal((await state.api.browse({ page: first.sections[0].morePage })).sections[0].links.length, 1);
  await assert.rejects(state.api.browse({ page: 'discovery:more:%7B%7D' }), /参数无效/);
});

test('standalone plugin decodes int64 IDs and complete cover transforms from a real-shaped response', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async address => {
    const path = new URL(address).pathname;
    if (path === '/luna/discover') return new Response('{"blocks":[{"type":"discover_playlist_mix","inner_block":[{"type":"discover_radio","inner_block_id":7713899103902269491,"resources":[{"type":"radio","resource_id":7713899103902269491,"style":{"title":"真实卡片","cover_url_list":[' + JSON.stringify(cover) + ']}}]}]}]}');
    return new Response('{}');
  };
  try {
    const plugin = await import('./index.js?discovery-regression');
    const result = await plugin.browse({ page: 'recommended' });
    const link = result.sections[0].links[0];
    assert.match(link.page, /7713899103902269491/);
    assert.equal(link.imageUrl, cover.urls[0] + cover.uri + '~tplv-b829550vbb-resize:240:240.png');
  } finally { globalThis.fetch = saved; }
});
