import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// No login, persistent account data or background task is required to ask
/// Android about notification permission.
class NotificationPermissionUi {
  const NotificationPermissionUi({
    this.channel = const MethodChannel('ru.sulfi/notification_permission'),
    this.supported,
  });
  final MethodChannel channel;
  final bool? supported;
  bool get available => supported ?? Platform.isAndroid;

  Future<bool?> status() async {
    if (!available) {
      return null;
    }
    try {
      return await channel.invokeMethod<bool>('status');
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  Future<bool> offerOnce() async {
    if (!available) {
      return false;
    }
    try {
      return await channel.invokeMethod<bool>('offer') ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  Future<bool> settings() async {
    if (!available) {
      return false;
    }
    try {
      await channel.invokeMethod<void>('settings');
      return true;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }
}

class NotificationPermissionSettings extends StatefulWidget {
  const NotificationPermissionSettings({
    super.key,
    this.permission = const NotificationPermissionUi(),
  });
  final NotificationPermissionUi permission;
  @override
  State<NotificationPermissionSettings> createState() =>
      _NotificationPermissionSettingsState();
}

class _NotificationPermissionSettingsState extends State<NotificationPermissionSettings>
    with WidgetsBindingObserver {
  bool? _enabled;
  bool _busy = false;
  int _readGeneration = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refresh());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refresh());
    }
  }

  Future<void> _refresh() async {
    final generation = ++_readGeneration;
    final value = await widget.permission.status();
    if (mounted && generation == _readGeneration) {
      setState(() => _enabled = value);
    }
  }

  Future<void> _settings() async {
    if (_busy) {
      return;
    }
    setState(() => _busy = true);
    final success = await widget.permission.settings();
    if (!mounted) {
      return;
    }
    setState(() => _busy = false);
    if (!success) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Откройте настройки Android → Приложения → Сульфи → Уведомления.'),
      ));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.permission.available) {
      return const SizedBox.shrink();
    }
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Icon(_enabled == true ? Icons.notifications_active_outlined : Icons.notifications_none),
      title: const Text('Системные уведомления'),
      subtitle: Text(switch (_enabled) {
        true => 'Разрешены',
        false => 'Отключены. Локальные функции доступны.',
        null => 'Состояние не подтверждено',
      }),
      trailing: TextButton(
        key: const Key('notification-settings'),
        onPressed: _busy ? null : _settings,
        child: const Text('Настроить'),
      ),
    );
  }
}
