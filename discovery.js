// Shared public discovery, official listening modes and replayable pagination.
// Provider cursors and exposure IDs stay inside this runtime, never in the UI.
export function createDiscovery({ request, image, song, fail, revision }) {
  const pages = new Map();
  const feeds = new Map();
  let epoch = revision();
  const current = () => {
    if (epoch === revision()) return;
    epoch = revision(); pages.clear(); feeds.clear();
  };
  const remember = state => {
    while (pages.size >= 128) pages.delete(pages.keys().next().value);
    const key = 'discovery:more:' + encodeURIComponent(JSON.stringify(state));
    pages.set(key, { state });
    return key;
  };
  const identity = value => {
    const id = typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
    if (!/^\d{1,32}$/.test(id)) throw fail('汽水音乐返回了无效的资源编号');
    return id;
  };
  const tracksOf = data => {
    if (!Array.isArray(data.items)) throw fail('汽水音乐没有返回可播放歌曲');
    const found = new Map();
    for (const row of data.items) {
      const track = row.entity?.track_wrapper?.track || row.entity?.track || row.track;
      if (track?.id) found.set(identity(track.id), song(track));
    }
    return [...found.values()];
  };
  function exploration(data, previous = { exposure: [], seen: [] }, initial = false) {
    const blocks = initial ? (data.blocks || []).filter(b => b.type === 'discover_playlist_mix').flatMap(b => b.inner_block || []) : data.inner_block;
    if (!Array.isArray(blocks)) throw fail('汽水音乐探索响应无效');
    const exposure = new Set(previous.exposure), seen = new Set(previous.seen);
    const playlists = [], links = [];
    for (const block of blocks) {
      if (!['discover_radio', 'discover_playlist', 'discover_track_top_list'].includes(block.type)) continue;
      const blockID = identity(block.inner_block_id);
      if (exposure.has(blockID)) continue;
      exposure.add(blockID);
      for (const resource of block.resources || []) {
        if (!['radio', 'playlist'].includes(resource.type)) continue;
        const rawID = identity(resource.resource_id || resource.entity?.playlist?.id || resource.entity?.radio?.radio_id);
        const style = resource.style || {}, key = resource.type + ':' + rawID;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = style.title || resource.entity?.playlist?.title || resource.entity?.radio?.radio_name;
        if (!title) continue;
        const imageUrl = (style.cover_url_list || []).map(image).find(Boolean) || image(resource.entity?.playlist?.url_cover);
        if (resource.type === 'playlist') {
          playlists.push({ id: rawID, name: title, description: style.desc || '', imageUrl });
        } else {
          let selection = { radio_id: rawID, flow_type: 2, trigger_info: '' };
          if (style.link) {
            const query = new URL(style.link).searchParams;
            const flow = Number(query.get('flow_type') ?? 2);
            if (!Number.isSafeInteger(flow) || flow < 0) throw fail('汽水音乐电台参数无效');
            selection = { ...selection, flow_type: flow, trigger_info: query.get('trigger_info') || '' };
          }
          const page = 'radio:' + rawID + '?' + new URLSearchParams({ flow_type: selection.flow_type,
            trigger_info: selection.trigger_info, title, subtitle: style.desc || '' });
          links.push({ title, subtitle: style.desc || '', imageUrl, page });
        }
      }
    }
    const state = { kind: 'explore', exposure: [...exposure].slice(-256), seen: [...seen].slice(-256),
      ...(data.next_cursor == null ? {} : { cursor: String(data.next_cursor) }),
      ...(data.session_id == null ? {} : { sessionID: String(data.session_id) }) };
    const more = data.has_more !== false && playlists.length + links.length > 0 && exposure.size > previous.exposure.length;
    return { title: '探索更多新模式', sections: [{ title: '探索更多新模式', playlists, links,
      ...(more ? { morePage: remember(state) } : {}) }] };
  }
  async function modes() {
    const data = await request('/luna/feed/mode', {});
    if (!Array.isArray(data.feed_mode_block)) throw fail('汽水音乐听歌模式响应无效');
    const seen = new Set();
    return { title: '听歌模式', sections: data.feed_mode_block.map(block => ({ title: block.title,
      stations: (block.feed_mode || []).filter(m => m.type === 'scene_mode').map(mode => {
        const selection = mode.entity?.feed_scene_mode;
        if (selection?.scene_mode_id == null && !selection?.sub_queue_type) throw fail('汽水音乐听歌模式参数无效');
        const id = selection.scene_mode_id != null ? 'scene:' + identity(selection.scene_mode_id) : 'preference:' + encodeURIComponent(selection.sub_queue_type);
        return { name: mode.text, imageUrl: image(mode.url_info), id };
      }).filter(mode => {
        if (seen.has(mode.id)) return false;
        seen.add(mode.id); return true;
      }) })).filter(section => section.stations.length) };
  }
  async function radioPage(state) {
    const data = await request('/luna/feed/radio/tracks', { ...state.selection, cursor: state.cursor || '' });
    const seen = new Set(state.seen || []);
    const tracks = tracksOf(data).filter(track => !seen.has(track.id));
    tracks.forEach(track => seen.add(track.id));
    const cursor = data.next_cursor == null ? '' : String(data.next_cursor);
    const more = data.has_more !== false && tracks.length > 0 && (!cursor || cursor !== state.cursor);
    return { title: state.title, subtitle: state.subtitle, sections: [{ tracks,
      ...(more ? { morePage: remember({ ...state, kind: 'radio', cursor, seen: [...seen].slice(-256) }) } : {}) }] };
  }
  async function browse({ page }) {
    current();
    if (page.startsWith('discovery:more:')) {
      let saved = pages.get(page);
      if (!saved) {
        if (page.length > 60000) throw fail('分页参数无效');
        let state;
        try { state = JSON.parse(decodeURIComponent(page.slice('discovery:more:'.length))); } catch { throw fail('分页参数无效'); }
        if (!['explore', 'radio'].includes(state?.kind) || !Array.isArray(state.seen) || state.seen.length > 256 ||
            !state.seen.every(id => typeof id === 'string' && /^(?:(?:radio|playlist):)?\d{1,32}$/.test(id)) ||
            (state.cursor != null && (typeof state.cursor !== 'string' || state.cursor.length > 8192))) throw fail('分页参数无效');
        if (state.kind === 'explore' && (!Array.isArray(state.exposure) || state.exposure.length > 256 ||
            !state.exposure.every(id => typeof id === 'string' && /^\d{1,32}$/.test(id)) ||
            (state.sessionID != null && (typeof state.sessionID !== 'string' || state.sessionID.length > 512)))) throw fail('分页参数无效');
        if (state.kind === 'radio') {
          identity(state.selection?.radio_id);
          if (!Number.isSafeInteger(state.selection.flow_type) || state.selection.flow_type < 0 ||
              typeof state.selection.trigger_info !== 'string' || state.selection.trigger_info.length > 8192 ||
              typeof state.title !== 'string' || typeof state.subtitle !== 'string') throw fail('分页参数无效');
        }
        while (pages.size >= 128) pages.delete(pages.keys().next().value);
        pages.set(page, saved = { state });
      }
      if (!saved.pending) saved.pending = (async () => {
        const state = saved.state;
        if (state.kind === 'radio') return radioPage(state);
        const data = await request('/luna/discover/mix', { block_type: 'discover_playlist_mix', sub_channel_id: -2,
          exposure_radio_list: state.exposure, ...(state.cursor == null ? {} : { cursor: state.cursor }),
          ...(state.sessionID == null ? {} : { session_id: state.sessionID }) });
        return exploration(data, state);
      })().catch(error => { saved.pending = null; throw error; });
      return saved.pending;
    }
    if (page === 'recommended') return exploration(await request('/luna/discover', { first_request: true, pc_new_discover_request: true }), undefined, true);
    if (page === 'categories' || page === 'listening-modes' || page === 'scene-modes') {
      return modes();
    }
    const radio = /^radio:(\d{1,32})\?(.{0,20000})$/.exec(page);
    if (radio) {
      const query = new URLSearchParams(radio[2]), flow_type = Number(query.get('flow_type'));
      if (!Number.isSafeInteger(flow_type) || flow_type < 0) throw fail('电台参数无效');
      return radioPage({ selection: { radio_id: radio[1], flow_type, trigger_info: query.get('trigger_info') || '' },
        title: query.get('title') || '分类音乐', subtitle: query.get('subtitle') || '', seen: [] });
    }
    if (/^radio:\d+$/.test(page)) return radioPage({ selection: { radio_id: page.slice(6), flow_type: 2, trigger_info: '' }, title: '分类音乐', seen: [] });
    if (page.startsWith('scene:') || page.startsWith('preference:')) return { title: '听歌模式', sections: [{ tracks: await stationNext(page) }] };
    throw fail('没有这个页面');
  }
  async function home() {
    current();
    const results = await Promise.allSettled([browse({ page: 'recommended' }), stations()]);
    if (results.every(r => r.status === 'rejected')) throw results[0].reason;
    return { title: '汽水音乐', sections: results.flatMap((result, index) => {
      if (result.status === 'rejected') return [{ title: index ? '推荐' : '探索更多新模式', empty: result.reason.message }];
      if (index) return [{ title: '推荐', stations: result.value, moreBuiltin: 'stations' }];
      return result.value.sections.map(section => ({ ...section, playlists: section.playlists?.slice(0, 12), links: section.links?.slice(0, 12), morePage: 'recommended' }));
    }) };
  }
  function feedState(id) {
    if (id !== 'recommendations' && !/^(scene:\d{1,15}|preference:[A-Za-z0-9_%.-]{1,384})$/.test(id)) throw fail('听歌模式编号无效');
    let state = feeds.get(id);
    if (!state) {
      while (feeds.size >= 64) feeds.delete(feeds.keys().next().value);
      feeds.set(id, state = { count: 0, played: [], preview: null, done: false });
    }
    return state;
  }
  async function feedBatch(id, state) {
    const started = epoch;
    if (state.done) return [];
    if (!state.pending) state.pending = (async () => {
      const feed_preference = id.startsWith('scene:') ? { scene_mode_id: Number(id.slice(6)) } : id.startsWith('preference:') ? { preference_mode: decodeURIComponent(id.slice(11)) } : undefined;
      const data = await request('/luna/feed/song-tab', { ...(feed_preference ? { feed_preference } : {}),
        played_media: state.played.map(t => ({ type: 'track', media_id: t.id, duration: Math.floor(t.duration / 1000), played_mills: -1 })),
        is_first_request: state.count === 0, is_did_first_request: false, feed_counts: { mix_session_count: state.count + 1 } });
      if (started !== revision()) throw fail('账号已切换，请重新打开听歌模式');
      const tracks = tracksOf(data);
      state.count++;
      const offered = new Map(state.played.map(track => [track.id, track]));
      for (const track of tracks) { offered.delete(track.id); offered.set(track.id, track); }
      state.played = [...offered.values()].slice(-30);
      state.done = data.has_more === false;
      return tracks;
    })().finally(() => { state.pending = null; });
    return state.pending;
  }
  async function stationNext(id) {
    current();
    const state = feedState(id);
    if (state.preview) { const tracks = state.preview; state.preview = null; return tracks; }
    return feedBatch(id, state);
  }
  async function stations() {
    current();
    const started = epoch;
    const rows = [{ id: 'recommendations', name: '播放推荐' }, { id: 'preference:familiar', name: '熟悉模式' }, { id: 'preference:fresh', name: '新鲜模式' }];
    return Promise.all(rows.map(async row => {
      const state = feedState(row.id);
      const tracks = state.preview || await feedBatch(row.id, state);
      if (started !== revision()) throw fail('账号已切换，请重新打开推荐');
      if (!tracks.length) throw fail('汽水音乐没有返回' + row.name + '的可播放歌曲');
      state.preview = tracks;
      return { ...row, imageUrl: tracks.find(t => t.album?.imageUrl)?.album.imageUrl };
    }));
  }
  return { home, browse, stations, stationNext };
}
