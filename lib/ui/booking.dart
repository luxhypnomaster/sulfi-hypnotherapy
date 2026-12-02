import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/p22_client_events.dart';

class BookingConfig {
  static const telegram = String.fromEnvironment(
    'BOOKING_TELEGRAM_URL',
    defaultValue: 'https://t.me/LuchikLuxxx',
  );
  static const email = String.fromEnvironment(
    'BOOKING_EMAIL',
    defaultValue: 'luxhypnomaster@gmail.com',
  );
  static const enabled = bool.fromEnvironment(
    'BOOKING_ENABLED',
    defaultValue: true,
  );
  static const label = 'Записаться к мастеру';
}

typedef BookingLauncher = Future<bool> Function(Uri uri);
typedef BookingClipboard = Future<void> Function(String value);

/// Hook supplied by the existing CLIENT controller. Capture identity once for
/// this dialog, not after returning from an external application.
Future<void> showBooking(BuildContext context, {
  P22ClientEvents? events,
  BookingLauncher? launcher,
  BookingClipboard? clipboard,
}) {
  final binding = events?.capture();
  Future<void> record({String? channel}) async {
    try {
      await events?.recordContact(binding, channel:channel);
    } catch (_) {
      // Booking remains usable offline or when telemetry is unavailable.
      // No successful delivery is reported to the user on this path.
    }
  }
  final launch = launcher ?? (uri) => launchUrl(uri,mode:LaunchMode.externalApplication);
  final copy = clipboard ?? (value) => Clipboard.setData(ClipboardData(text:value));
  final result = showDialog<void>(
    context:context,
    builder:(ctx) => _BookingDialog(
      launch:launch, copy:copy, onHandoff:(channel) => record(channel:channel),
    ),
  );
  // Exactly one OPENED per dialog invocation; not on widget rebuild.
  unawaited(record());
  return result;
}

class _BookingDialog extends StatefulWidget {
  const _BookingDialog({required this.launch,required this.copy,required this.onHandoff});
  final BookingLauncher launch;
  final BookingClipboard copy;
  final Future<void> Function(String channel) onHandoff;
  @override
  State<_BookingDialog> createState() => _BookingDialogState();
}
class _BookingDialogState extends State<_BookingDialog> {
  bool busy = false;

  Future<void> open(String channel, Uri? uri, String fallback) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      var launched = false;
      if (uri != null) {
        try {
          launched = await widget.launch(uri);
        } catch (_) {
          // A failed launcher is not a HANDOFF.
        }
      }
      if (launched) {
        // Record even if the dialog was dismissed while launch was pending;
        // the captured account/epoch is checked by the event store.
        await widget.onHandoff(channel);
      } else {
        try {
          await widget.copy(fallback);
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(
              content:Text(channel == 'telegram' ? 'Ссылка скопирована.' : 'Адрес скопирован: $fallback'),
            ));
          }
        } catch (_) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
              content:Text('Не удалось открыть контакт или скопировать адрес.'),
            ));
          }
        }
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final telegram = Uri.tryParse(BookingConfig.telegram);
    final validTelegram = telegram != null && telegram.scheme == 'https' && telegram.host.isNotEmpty;
    return SimpleDialog(
      title:const Text(BookingConfig.label),
      children:[
        if (BookingConfig.enabled && BookingConfig.telegram.isNotEmpty)
          SimpleDialogOption(
            key:const Key('booking-telegram'),
            onPressed:busy ? null : () => open('telegram',validTelegram ? telegram : null,BookingConfig.telegram),
            child:const Text('Telegram'),
          ),
        if (BookingConfig.enabled && BookingConfig.email.isNotEmpty)
          SimpleDialogOption(
            key:const Key('booking-email'),
            onPressed:busy ? null : () => open('email',Uri(
              scheme:'mailto',path:BookingConfig.email,
              queryParameters:{'subject':'Запись на консультацию'},
            ),BookingConfig.email),
            child:const Text('Электронная почта'),
          ),
        if (!BookingConfig.enabled || BookingConfig.telegram.isEmpty && BookingConfig.email.isEmpty)
          const Padding(padding:EdgeInsets.all(16),child:Text('Контакты пока не настроены.')),
        if (BookingConfig.email.isEmpty)
          const Padding(padding:EdgeInsets.all(12),child:Text('Email пока не указан.')),
      ],
    );
  }
}
