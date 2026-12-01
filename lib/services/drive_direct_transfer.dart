import 'alchemist_errors.dart';
import 'alchemist_http.dart';
import 'diary_api.dart';

/// Bytes only. The existing queue owns identity, checkpoints and final receipts.
/// URLs come from an admitted server operation and are held in memory.
class DriveDirectTransfer {
  const DriveDirectTransfer({this.http = const AlchemistHttp()});
  final AlchemistHttp http;
  static const enabled = bool.fromEnvironment('SULFI_P22_DIRECT_DRIVE');
  static const chunkBytes = 256 * 1024;
  static const _downloadHosts = {
    'drive.google.com',
    'drive.usercontent.google.com',
  };

  bool _active(Map grant) {
    final expires = grant['expiresAtMs'];
    final now = DateTime.now().millisecondsSinceEpoch;
    return expires is int && expires > now && expires - now <= 15 * 60 * 1000;
  }

  Uri? _url(Object? raw) {
    if (raw is! String || raw.length > 2048) return null;
    final uri = Uri.tryParse(raw);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.port != 443 ||
        uri.userInfo.isNotEmpty ||
        uri.hasFragment) {
      return null;
    }
    return uri;
  }

  bool _downloadUrl(Uri uri, String fileId) {
    final query = uri.queryParametersAll;
    return _downloadHosts.contains(uri.host) &&
        ((uri.host == 'drive.google.com' && uri.path == '/uc') ||
            (uri.host == 'drive.usercontent.google.com' &&
                uri.path == '/download')) &&
        query['id']?.length == 1 &&
        query['id']?.single == fileId;
  }

  /// Only deliberately public, immutable assets use the bearer-free read path.
  Future<List<int>?> download(
    Map<String, dynamic> asset,
    int offset,
    int length,
    void Function() check,
  ) async {
    final grant = asset['directDownload'];
    if (grant is! Map ||
        grant['kind'] != 'drive-public-v1' ||
        grant['assetRevisionId'] != asset['assetRevisionId'] ||
        grant['sha256'] != asset['sha256'] ||
        grant['byteLength'] != asset['byteLength'] ||
        !_active(grant)) {
      return null;
    }
    final id = grant['fileId'];
    var uri = _url(grant['url']);
    if (id is! String ||
        !RegExp(r'^[A-Za-z0-9_-]{1,180}$').hasMatch(id) ||
        uri == null ||
        !_downloadUrl(uri, id)) {
      return null;
    }
    final end = offset + length - 1, size = asset['byteLength'];
    for (var hop = 0; hop < 4; hop++) {
      if (!_active(grant)) return null;
      check();
      late final AlchemistBytesResponse response;
      try {
        response = await http.requestBytes('GET', uri!, {
          'Range': 'bytes=$offset-$end',
          'Accept-Encoding': 'identity',
        }, maxBytes: length);
      } catch (_) {
        check();
        return null;
      }
      check();
      if (const [301, 302, 303, 307, 308].contains(response.status)) {
        final raw = response.headers['location'];
        if (raw == null || raw.length > 2048) return null;
        final next = uri.resolveUri(Uri.tryParse(raw) ?? Uri());
        uri = _url(next.toString());
        if (uri == null || !_downloadUrl(uri, id)) return null;
        continue;
      }
      final contentRange = response.headers['content-range'];
      final exactRange =
          response.status == 206 && contentRange == 'bytes $offset-$end/$size';
      final entireFile =
          response.status == 200 &&
          offset == 0 &&
          length == size &&
          contentRange == null;
      if ((exactRange || entireFile) &&
          response.headers['content-type'] != 'text/html' &&
          response.bytes.length == length) {
        return response.bytes;
      }
      return null;
    }
    return null;
  }

  Future<int> upload(
    Map grant, {
    required String mime,
    required int size,
    required void Function() check,
    Future<void> Function()? requireNetworkLease,
    int? offset,
    List<int>? bytes,
  }) async {
    final uri = _url(grant['url']);
    final query = uri?.queryParametersAll;
    if (grant['kind'] != 'drive-resumable-v1' ||
        !_active(grant) ||
        uri?.host != 'www.googleapis.com' ||
        uri?.path != '/upload/drive/v3/files' ||
        query == null ||
        query.keys.any((key) => !['uploadType', 'upload_id'].contains(key)) ||
        query['upload_id']?.length != 1 ||
        !RegExp(r'^[A-Za-z0-9_-]{1,512}$')
            .hasMatch(query['upload_id']!.single) ||
        (query.containsKey('uploadType') &&
            (query['uploadType']!.length != 1 ||
                query['uploadType']!.single != 'resumable'))) {
      throw _unavailable;
    }
    final data = bytes ?? const <int>[];
    if ((offset == null && data.isNotEmpty) ||
        (offset != null &&
            (offset < 0 ||
                data.isEmpty ||
                data.length > chunkBytes ||
                offset + data.length > size))) {
      throw _unavailable;
    }
    check();
    await requireNetworkLease?.call();
    check();
    late final AlchemistBytesResponse response;
    try {
      response = await http.requestBytes(
        'PUT',
        uri!,
        {
          'Content-Type': mime,
          'Content-Range': offset == null
              ? 'bytes */$size'
              : 'bytes $offset-${offset + data.length - 1}/$size',
        },
        bytes: data,
        maxBytes: 16 * 1024,
      );
    } catch (_) {
      check();
      throw _unavailable;
    }
    await requireNetworkLease?.call();
    check();
    if (response.status == 404 || response.status == 410) {
      // A final PUT can have committed despite losing its response. The
      // caller reconciles through the server; the upload URL proves nothing.
      throw _unavailable;
    }
    if (response.status == 308 && response.headers['location'] == null) {
      final range = response.headers['range'];
      final match = range == null
          ? null
          : RegExp(r'^bytes=0-(\d+)$').firstMatch(range);
      final last = int.tryParse(match?.group(1) ?? '');
      final next = last == null ? 0 : last + 1;
      if ((range == null || last != null) &&
          next >= (offset ?? 0) &&
          next < size &&
          (offset == null || next <= offset + data.length)) {
        return next;
      }
    } else if ((response.status == 200 || response.status == 201) &&
        (offset == null || offset + data.length == size)) {
      return size;
    }
    throw _unavailable;
  }

  static const _unavailable = AlchemistFailure(
    'Прямая передача прервалась. Повторите с сохранённой позиции.',
    503,
    'DIRECT_DRIVE_UNAVAILABLE',
    DiaryFailure.network,
    true,
  );
}
