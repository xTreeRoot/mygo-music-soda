"""Verify discovery and cover in each mobile worktree's native QuickJS using synthetic responses."""
import argparse
import ctypes
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import urllib.parse
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--ios', required=True, type=Path)
parser.add_argument('--android', required=True, type=Path)
args = parser.parse_args()
plugin = Path(__file__).resolve().parents[1]


def verify(platform, host, temporary):
    native = host / 'ios/Sources/MBJavaScript'
    library = temporary / (platform + '.dylib')
    subprocess.run(['clang', '-shared', '-fPIC', '-O2', '-DCONFIG_VERSION="2026-06-04"',
                    '-I' + str(native / 'include'), str(native / 'MBJavaScript.c'),
                    *[str(native / 'vendor' / name) for name in
                      ['quickjs.c', 'dtoa.c', 'libregexp.c', 'libunicode.c', 'cutils.c']],
                    '-o', str(library)], check=True, capture_output=True)
    lib = ctypes.CDLL(str(library))
    libc = ctypes.CDLL(None)
    libc.strdup.argtypes = [ctypes.c_char_p]
    libc.strdup.restype = ctypes.c_void_p
    callback_type = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p)
    saved = {
        'qishuiDevice': {'version': 1, 'id': '1234567890123456', 'install': '123456789012345'},
        'qishuiAccount': {'version': 1, 'id': '99', 'active': True, 'cookies': [{'name': 'sessionid', 'value': 'fixture', 'domain': 'api.qishui.com', 'path': '/'}]},
    }

    def host_call(_opaque, operation, arguments):
        try:
            op, a = operation.decode(), json.loads(arguments)
            if op == 'storage.get': value = saved.get(a[0])
            elif op == 'storage.set': saved[a[0]] = a[1]; value = None
            elif op == 'storage.remove': saved.pop(a[0], None); value = None
            elif op == 'md5': value = hashlib.md5(a[0].encode()).hexdigest()
            elif op == 'aes':
                value = subprocess.check_output(['openssl', 'enc', '-aes-128-ecb', '-K', a[0].encode().hex()], input=a[1].encode()).hex()
            elif op == 'url':
                u = urllib.parse.urlsplit(urllib.parse.urljoin(a[1], a[0]) if len(a) > 1 else a[0])
                value = {'href': u.geturl(), 'protocol': u.scheme + ':', 'host': u.netloc,
                         'hostname': u.hostname or '', 'pathname': u.path or '/',
                         'search': '?' + u.query if u.query else '', 'hash': '#' + u.fragment if u.fragment else ''}
            elif op == 'setting': value = ''
            elif op == 'console': value = None
            elif op == 'language': value = 'zh-CN'
            elif op == 't': value = a[0]
            else: raise ValueError('Unexpected host operation ' + op)
            result = {'value': value}
        except Exception as error:
            result = {'error': str(error)}
        return libc.strdup(json.dumps(result, ensure_ascii=False).encode())

    callback = callback_type(host_call)
    lib.mbjs_create.argtypes = [callback_type, ctypes.c_void_p, ctypes.c_size_t]
    lib.mbjs_create.restype = ctypes.c_void_p
    lib.mbjs_evaluate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
    lib.mbjs_start.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    lib.mbjs_settle.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
    for name in ['mbjs_take_event', 'mbjs_result', 'mbjs_error_code']:
        getattr(lib, name).argtypes = [ctypes.c_void_p]
        getattr(lib, name).restype = ctypes.c_void_p
    lib.mbjs_free_string.argtypes = [ctypes.c_void_p]
    lib.mbjs_destroy.argtypes = [ctypes.c_void_p]
    pointer = lib.mbjs_create(callback, None, 256 << 20)
    requests = []
    has_mv = True

    def text(name):
        value = getattr(lib, name)(pointer)
        if not value: return None
        result = ctypes.string_at(value).decode()
        lib.mbjs_free_string(value)
        return result

    def finish(status):
        for _ in range(100):
            if status < 0: raise RuntimeError((text('mbjs_error_code'), text('mbjs_result')))
            if status == 1: return json.loads(text('mbjs_result'))
            event = json.loads(text('mbjs_take_event'))
            # Timeout events stay pending while the synthetic HTTP response completes.
            if event['kind'] in ['timer', 'cancel']: continue
            assert event['kind'] == 'fetch', event['kind']
            url = urllib.parse.urlsplit(event['url'])
            requests.append(url.path)
            body_in = json.loads(event.get('body') or '{}')
            query = urllib.parse.parse_qs(url.query)
            assert url.hostname == 'api.qishui.com'
            assert query['device_id'] == ['1234567890123456'] and query['iid'] == ['123456789012345']
            cover = {'uri': 'cover', 'urls': ['https://p3-luna.douyinpic.com/img/'], 'template_prefix': 'tplv-b829550vbb'}
            def card(n):
                return {'type': 'discover_radio', 'inner_block_id': str(n), 'resources': [{'type': 'radio', 'resource_id': str(n), 'style': {'title': '探索音乐', 'cover_url_list': [cover]}}]}
            if url.path == '/luna/pc/discover':
                body = {'blocks': [{'type': 'discover_playlist_mix', 'inner_block': [card(7713899103902269491)]}]}
            elif url.path == '/luna/pc/discover/mix':
                assert body_in['exposure_radio_list'] == ['7713899103902269491']
                body = {'inner_block': [card(32)], 'has_more': False}
            elif url.path == '/luna/pc/feed/mode':
                body = {'feed_mode_block': [{'title': '场景音乐', 'feed_mode': [{'type': 'scene_mode', 'text': '模式', 'url_info': cover, 'entity': {'feed_scene_mode': {'scene_mode_id': n}}} for n in range(45)]}]}
            elif url.path == '/luna/pc/feed/song-tab':
                preference = body_in.get('feed_preference', {})
                track_id = '126' if preference.get('scene_mode_id') else '124' if preference.get('preference_mode') == 'familiar' else '125' if preference.get('preference_mode') == 'fresh' else '123'
                body = {'items': [{'entity': {'track_wrapper': {'track': {'id': track_id, 'name': '推荐歌曲', 'album': {'url_cover': cover}}}}}]}
            else: raise AssertionError(url.path)
            answer = {'status': 200, 'url': event['url'], 'headers': {}, 'setCookies': [], 'body': json.dumps(body)}
            status = lib.mbjs_settle(pointer, event['id'], 1, json.dumps(answer).encode(), 100)
        raise AssertionError('Too many runtime events')

    def call(name, values):
        return finish(lib.mbjs_start(pointer, name.encode(), json.dumps(values).encode(), 100))

    try:
        bootstrap = (host / 'ios/Sources/MBFoundation/Resources/PluginBootstrap.js').read_text()
        if platform == 'android':
            bootstrap = bootstrap.replace('platform: "ios", arch: "arm64"', 'platform: "android", arch: "arm64"')
        finish(lib.mbjs_evaluate(pointer, bootstrap.encode(), b'host.js', 0, 100))
        with zipfile.ZipFile(plugin / 'dist/plugin-universal.zip') as archive:
            source = archive.read('index.js')
        finish(lib.mbjs_evaluate(pointer, source, b'plugin.js', 1, 500))
        first = call('browse', {'page': 'recommended'})
        link = first['sections'][0]['links'][0]
        assert '7713899103902269491' in link['page']
        assert link['imageUrl'].endswith('~tplv-b829550vbb-resize:240:240.png')
        route = first['sections'][0]['morePage']
        next_page = call('browse', {'page': route})
        assert len(next_page['sections'][0]['links']) == 1 and 'morePage' not in next_page['sections'][0]
        count = len(requests)
        assert call('browse', {'page': route}) == next_page and len(requests) == count
        modes = call('browse', {'page': 'scene-modes'})
        assert len(modes['sections'][0]['stations']) == 45
        stations = call('stations', {})
        assert len(stations) == 3 and all(s['imageUrl'] for s in stations)
        count = len(requests)
        assert call('stationNext', {'id': 'recommendations'})[0]['id'] == '123' and len(requests) == count
        assert call('stationNext', {'id': 'preference:familiar'})[0]['id'] == '124' and len(requests) == count
        assert call('stationNext', {'id': 'preference:fresh'})[0]['id'] == '125' and len(requests) == count
        assert call('stationNext', {'id': 'scene:3'})[0]['id'] == '126'
        home = call('home', {})
        assert len(home['sections']) == 2 and 'stations' not in home['sections'][0]
        assert len(home['sections'][-1]['stations']) == 3
        print('PASS', platform, 'native QuickJS: PC identity/discovery paging/45 separate modes/three distinct recommendations/scene selection/preview reuse')
    finally:
        lib.mbjs_destroy(pointer)


with tempfile.TemporaryDirectory(prefix='soda-discovery-runtime-') as directory:
    for platform, host in [('ios', args.ios), ('android', args.android)]:
        verify(platform, host, Path(directory))
