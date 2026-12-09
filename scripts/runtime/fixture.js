// Synthetic discovery only; no user session or platform writes.
globalThis.host = { platform: 'darwin', storage: { get: () => null, set: () => {}, remove: () => {} } };
globalThis.fetch = async address => {
  const path = new URL(address).pathname;
  const cover = { uri: 'cover', urls: ['https://p3-luna.douyinpic.com/img/'], template_prefix: 'tplv-b829550vbb' };
  let data;
  if (path === '/luna/discover') data = { blocks: [{ type: 'discover_playlist_mix', inner_block: [{ type: 'discover_radio', inner_block_id: '1',
    resources: [{ type: 'radio', resource_id: '7', style: { title: '探索音乐', cover_url_list: [cover] } }] }] }] };
  else if (path === '/luna/feed/mode') data = { feed_mode_block: [{ title: '场景音乐', feed_mode: Array.from({ length: 45 }, (_, id) => ({
    type: 'scene_mode', text: '模式', url_info: cover, entity: { feed_scene_mode: { scene_mode_id: id } } })) }] };
  else if (path === '/luna/pc/feed/song-tab') data = { items: [{ track: { id: '1', name: '推荐歌曲', album: { url_cover: cover } } }] };
  else throw Error('Unexpected fixture ' + path);
  return new Response(JSON.stringify(data));
};
