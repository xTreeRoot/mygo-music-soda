// Synthetic discovery only; no user session or platform writes.
const fixtureStorage = new Map([
  ['qishuiDevice', { version: 1, id: '1234567890123456', install: '123456789012345' }],
  ['qishuiAccount', { version: 1, id: '99', active: true, cookies: [{ name: 'sessionid', value: 'fixture', domain: 'api.qishui.com', path: '/' }] }],
]);
globalThis.host = { platform: 'darwin', storage: { get: key => fixtureStorage.get(key), set: (key, value) => fixtureStorage.set(key, value), remove: key => fixtureStorage.delete(key) },
  crypto: { md5: () => '0123456789abcdef0123456789abcdef' } };
globalThis.fetch = async (address, options) => {
  const url = new URL(address), path = url.pathname, body = JSON.parse(options.body);
  if (url.hostname !== 'api.qishui.com' || url.searchParams.get('device_id') !== '1234567890123456' || url.searchParams.get('iid') !== '123456789012345') throw Error('missing PC device identity');
  if (!options.headers['X-SS-STUB'] || options.headers.Cookie !== 'sessionid=fixture') throw Error('missing PC account headers');
  const cover = { uri: 'cover', urls: ['https://p3-luna.douyinpic.com/img/'], template_prefix: 'tplv-b829550vbb' };
  let data;
  if (path === '/luna/pc/discover') data = { blocks: [{ type: 'discover_playlist_mix', inner_block: [{ type: 'discover_radio', inner_block_id: '1',
    resources: [{ type: 'radio', resource_id: '7', style: { title: '探索音乐', cover_url_list: [cover] } }] }] }] };
  else if (path === '/luna/pc/feed/mode') data = { feed_mode_block: [{ title: '场景音乐', feed_mode: Array.from({ length: 45 }, (_, id) => ({
    type: 'scene_mode', text: '模式', url_info: cover, entity: { feed_scene_mode: { scene_mode_id: id } } })) }] };
  else if (path === '/luna/pc/feed/song-tab') {
    const preference = body.feed_preference;
    const id = preference?.scene_mode_id ? '4' : preference?.preference_mode === 'familiar' ? '2' : preference?.preference_mode === 'fresh' ? '3' : '1';
    data = { items: [{ entity: { track_wrapper: { track: { id, name: '推荐歌曲', album: { url_cover: cover } } } } }] };
  }
  else throw Error('Unexpected fixture ' + path);
  return new Response(JSON.stringify(data));
};
