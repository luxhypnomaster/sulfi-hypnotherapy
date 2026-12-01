import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_api.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_http.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_install.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_media_transfer.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/drive_direct_transfer.dart';

import 'support/task15_fixture.dart';

typedef BinaryRequest = Future<AlchemistBytesResponse> Function(
  String,
  Uri,
  Map<String, String>,
  List<int>?,
);

class ControlledHttp extends AlchemistHttp {
  const ControlledHttp(this.handle);
  final BinaryRequest handle;

  @override
  Future<AlchemistBytesResponse> requestBytes(
    String method,
    Uri uri,
    Map<String, String> headers, {
    List<int>? bytes,
    int maxBytes = 2 * 1024 * 1024,
    String? envelope,
  }) async {
    expect(headers.keys, isNot(contains('Authorization')));
    final response = await handle(method, uri, headers, bytes);
    expect(response.bytes.length, lessThanOrEqualTo(maxBytes));
    return response;
  }
}

AlchemistBytesResponse reply(
  int status, {
  List<int> bytes = const [],
  Map<String, String> headers = const {},
}) => (status: status, bytes: bytes, headers: headers);

DiaryResponse rpcResult(Map<String, dynamic> data) =>
    DiaryResponse(200, jsonEncode({'ok': true, 'status': 200, 'result': data}));

const _chunk = DriveDirectTransfer.chunkBytes;
final _payload = List<int>.generate(_chunk + 31, (i) => i % 251);
final _hash = sha256.convert(_payload).toString();
final _endpoint = Uri.parse(
  'https://script.google.com/macros/s/controlled/exec',
);
int get _expiry =>
    DateTime.now().add(const Duration(minutes: 1)).millisecondsSinceEpoch;

Map<String, dynamic> _descriptor() => {
  'assetRevisionId': 'asset-fixture',
  'byteLength': _payload.length,
  'sha256': _hash,
  'directDownload': {
    'kind': 'drive-public-v1',
    'fileId': 'file-fixture',
    'assetRevisionId': 'asset-fixture',
    'byteLength': _payload.length,
    'sha256': _hash,
    'expiresAtMs': _expiry,
    'url': 'https://drive.google.com/uc?export=download&id=file-fixture',
  },
};

void main() {
  test('direct download resumes journal, verifies hash and uses the existing receipt', () async {
    final f = await Fixture15.open();
    try {
      final ranges = <String>[];
      var pause = false, receipts = 0;
      final transport = DriveDirectTransfer(
        http: ControlledHttp((method, url, headers, _) async {
          expect(method, 'GET');
          if (url.host == 'drive.google.com') {
            return reply(
              303,
              headers: {
                'location': 'https://drive.usercontent.google.com/download?id=file-fixture',
              },
            );
          }
          ranges.add(headers['Range']!);
          final match = RegExp(r'bytes=(\d+)-(\d+)').firstMatch(ranges.last)!;
          final low = int.parse(match[1]!), high = int.parse(match[2]!);
          return reply(
            206,
            bytes: _payload.sublist(low, high + 1),
            headers: {'content-range': 'bytes $low-$high/${_payload.length}'},
          );
        }),
      );
      final api = AlchemistApi(
        _endpoint,
        connection: (_, _, _, body) async {
          expect(jsonDecode(body!)['operation'], 'media.finalizeDownload');
          receipts++;
          return rpcResult({
            'verified': true,
            'assetRevisionId': 'asset-fixture',
          });
        },
      );
      Future<File> run() =>
          AlchemistInstall(
            f.c.capsules!,
            api,
            directDrive: transport,
          ).downloadAsset(
            _descriptor(),
            interrupted: () => pause,
            progress: (done, _) {
              if (ranges.length == 1 && done == _chunk) pause = true;
            },
          );
      await expectLater(run(), throwsA(isA<FormatException>()));
      expect(receipts, 0);
      pause = false;
      final file = await AlchemistInstall(
        f.c.capsules!,
        api,
        directDrive: transport,
      ).downloadAsset(_descriptor());
      expect(await file.readAsBytes(), _payload);
      expect(ranges, [
        'bytes=0-${_chunk - 1}',
        'bytes=$_chunk-${_payload.length - 1}',
      ]);
      expect(receipts, 1);
    } finally {
      await f.close();
    }
  });

  test(
    'external redirects and wrong Range are rejected before journaling',
    () async {
      var requests = 0;
      final redirect = DriveDirectTransfer(
        http: ControlledHttp((_, _, _, _) async {
          requests++;
          return reply(
            302,
            headers: {'location': 'https://accounts.google.com/login'},
          );
        }),
      );
      expect(await redirect.download(_descriptor(), 0, _chunk, () {}), isNull);
      expect(requests, 1);
      final wrongRange = DriveDirectTransfer(
        http: ControlledHttp((_, _, _, _) async {
          return reply(
            206,
            bytes: _payload.sublist(0, _chunk),
            headers: {'content-range': 'bytes 1-$_chunk/${_payload.length}'},
          );
        }),
      );
      expect(
        await wrongRange.download(_descriptor(), 0, _chunk, () {}),
        isNull,
      );
      final expired = _descriptor();
      expired['directDownload']['expiresAtMs'] = 1;
      expect(await redirect.download(expired, 0, _chunk, () {}), isNull);
      expect(requests, 1);

      await expectLater(
        redirect.upload(
          {
            'kind': 'drive-resumable-v1',
            'url': 'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture&session_crd=fixture-private',
            'expiresAtMs': DateTime.now().millisecondsSinceEpoch + 60000,
          },
          mime: 'audio/wav',
          size: _payload.length,
          check: () {},
        ),
        throwsA(isA<Exception>()),
      );
      expect(requests, 1);
    },
  );

  test('direct upload reconciles lost PUT in the existing journal and commits on the server', () async {
    final f = await Fixture15.open();
    try {
      final local = File('${f.root.path}/fixture.wav');
      await local.writeAsBytes(_payload);
      var providerOffset = 0, lostResponse = true, receipts = 0;
      final requests = <String>[];
      final transport = DriveDirectTransfer(
        http: ControlledHttp((method, url, headers, data) async {
          expect(method, 'PUT');
          expect(url.host, 'www.googleapis.com');
          final range = headers['Content-Range']!;
          requests.add(range);
          if (data!.isEmpty) {
            return reply(
              308,
              headers: {
                if (providerOffset > 0)
                  'range': 'bytes=0-${providerOffset - 1}',
              },
            );
          }
          final end = providerOffset + data.length;
          expect(data, _payload.sublist(providerOffset, end));
          providerOffset = end;
          if (lostResponse) {
            lostResponse = false;
            throw const SocketException('controlled pending receipt');
          }
          return reply(201);
        }),
      );
      final api = AlchemistApi(
        _endpoint,
        connection: (_, _, _, body) async {
          switch (jsonDecode(body!)['operation']) {
            case 'media.beginUpload':
              return rpcResult({
                'sessionId': 'session-fixture',
                'offset': 0,
                'directUpload': {
                  'kind': 'drive-resumable-v1',
                  'sessionId': 'session-fixture',
                  'byteLength': _payload.length,
                  'sha256': _hash,
                  'expiresAtMs': _expiry,
                  'url':
                      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${'s' * 240}',
                },
              });
            case 'media.commitUpload':
              expect(providerOffset, _payload.length);
              receipts++;
              return rpcResult({
                'assetRevisionId': 'asset-fixture',
                'logicalId': 'track-fixture',
                'revisionId': 'rev-fixture',
                'sha256': _hash,
                'byteLength': _payload.length,
              });
            default:
              throw StateError('Unexpected control request');
          }
        },
      );
      Future<Map<String, dynamic>> run() =>
          AlchemistMediaTransfer(f.db, api, directDrive: transport).upload(
            local,
            logicalId: 'track-fixture',
            revisionId: 'rev-fixture',
            mime: 'audio/wav',
          );
      await expectLater(run(), throwsA(isA<Exception>()));
      expect(receipts, 0);
      expect((await run())['assetRevisionId'], 'asset-fixture');
      expect(receipts, 1);
      expect(requests, [
        'bytes */${_payload.length}',
        'bytes 0-${_chunk - 1}/${_payload.length}',
        'bytes */${_payload.length}',
        'bytes $_chunk-${_payload.length - 1}/${_payload.length}',
      ]);
      expect(await local.readAsBytes(), _payload);
    } finally {
      await f.close();
    }
  });
}
