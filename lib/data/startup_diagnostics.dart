import 'dart:io';
import 'storage_preflight.dart';

String startupFailureCode(String stage, Object error) {
  final safeStage = RegExp(r'^LD-(0[1-9]|1[0-3]|11[A-I])$').hasMatch(stage)
      ? stage : 'LD-00';
  final kind = error is StorageChangingException ? 'BUSY' :
      error is FileSystemException ? 'IO' :
      error is FormatException ? 'FORMAT' : 'OTHER';
  return '$safeStage-$kind';
}
