import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/data/startup_diagnostics.dart';
import 'package:sulfi_hypnotherapy/data/storage_preflight.dart';

void main() {
  test('diagnostic codes classify failures without private payload', () {
    expect(startupFailureCode('LD-02', const StorageChangingException()), 'LD-02-BUSY');
    expect(startupFailureCode('LD-05', const FileSystemException('secret', '/private/audio')), 'LD-05-IO');
    expect(startupFailureCode('LD-09', const FormatException('private diary')), 'LD-09-FORMAT');
    expect(startupFailureCode('LD-12', StateError('token')), 'LD-12-OTHER');
    for (final suffix in 'ABCDEFGHI'.split('')) {
      expect(startupFailureCode('LD-11$suffix', const FormatException('private')), 'LD-11$suffix-FORMAT');
    }
    expect(startupFailureCode('LD-11J', StateError('token')), 'LD-00-OTHER');
    expect(startupFailureCode('private path', StateError('token')), 'LD-00-OTHER');
  });
}
