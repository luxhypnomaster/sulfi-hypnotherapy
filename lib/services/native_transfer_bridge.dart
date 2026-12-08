import 'dart:io';

import 'package:flutter/services.dart';

import 'alchemist_api.dart';
import 'alchemist_diary_api.dart';
import 'alchemist_errors.dart';
import 'diary_api.dart';
import 'p22_native_credentials.dart';

/// Small platform authority bridge. No task payload/receipt is duplicated here.
class NativeTransferBridge {
  static const channel = MethodChannel('ru.sulfi/transfers18');
  static bool get available => Platform.isAndroid;

  static Future<void> authorize(
    AlchemistApi api,
    DiaryApi? identity, {
    String networkPolicy = 'any',
  }) async {
    final scope = api.currentIdentityScope ?? 'public';
    final public = scope == 'public';
    final r1 = P22NativeCredentials.enabled &&
        const String.fromEnvironment('SULFI_EDITION') == 'client' && !public;
    String? token;
    int? r1ExpiresAt;
    int? legacyExpiresAt;
    String? legacyRole;
    if (r1) {
      final owner = api.ownerBinding, epoch = api.identityEpoch?.call() ?? 0;
      if (identity is! AlchemistDiaryApi || owner == null) {
        throw AlchemistFailure.server(401,'AUTH_REQUIRED');
      }
      final session = await P22NativeCredentials(api.endpoint.toString()).restore(
          owner:owner,epoch:epoch,product:'CLIENT',minValidityMs:5000);
      r1ExpiresAt = session.expiresAt;
      // Preserve an already verified GAS session for unrelated legacy jobs,
      // but never restore it as a prerequisite to R1 background work.
      if (!identity.usesR1Identity && identity.readerAuthenticated &&
          identity.identityExpiresAt!.isAfter(DateTime.now().add(const Duration(minutes:1)))) {
        token = await identity.verifiedIdentityToken();
        legacyExpiresAt = identity.identityExpiresAt!.millisecondsSinceEpoch;
        legacyRole = identity.verifiedRole;
      }
      if (api.ownerBinding != owner || scope != identity.readerScope ||
          (api.identityEpoch?.call() ?? 0) != epoch) {
        throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      }
    } else if (!public) {
      if (identity is! AlchemistDiaryApi) {
        throw const FormatException('Google-сессия недоступна');
      }
      token = await identity.verifiedIdentityToken();
      if (scope != identity.readerScope) {
        throw const AlchemistFailure(
          'Аккаунт изменился.',
          401,
          'ACCOUNT_CHANGED',
        );
      }
    }
    await channel.invokeMethod('authorize', {
      'endpoint': api.endpoint.toString(),
      'scope': scope,
      'ownerBinding': public ? 'public' : api.ownerBinding,
      'role': public ? 'PUBLIC' : r1 ? 'CLIENT' : identity!.verifiedRole,
      if (r1) ...{'r1':true,'legacyExpiresAt':legacyExpiresAt,'legacyRole':legacyRole},
      'expiresAt': r1 ? r1ExpiresAt : public
          ? DateTime.now().add(const Duration(hours: 1)).millisecondsSinceEpoch
          : identity!.identityExpiresAt!.millisecondsSinceEpoch,
      'token': token,
      'networkPolicy': networkPolicy,
    });
  }

  static Future<void> start() async {
    final state = await channel.invokeMethod<String>('start');
    if (state == 'WAITING_POLICY') {
      throw const AlchemistFailure(
        'Android отложил передачу. Задача сохранена в очереди.',
        0,
        'WAITING_POLICY',
      );
    }
  }

  static Future<void> wakeExisting(String owner, {required bool urgent}) =>
    channel.invokeMethod<void>('wakeExisting', {'ownerBinding':owner, 'urgent':urgent});

  static Future<void> revoke() async {
    if (available) {
      try {
        final state = await P22NativeCredentials.revoke();
        if (state == 'REMOTE_PENDING') {
          throw const AlchemistFailure(
            'Protocol22 R1: локальный выход выполнен; удалённый ожидает подтверждения.',
            409, 'IAM_R1_LOGOUT_PENDING', DiaryFailure.authorization);
        }
      } finally { await channel.invokeMethod('revoke'); }
    }
  }

  static Future<void> control(String name, String action, String owner) async {
    await channel.invokeMethod('control', {
      'name': name,
      'action': action,
      'ownerBinding': owner,
    });
  }
}
