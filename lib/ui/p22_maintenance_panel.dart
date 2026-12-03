import 'dart:async';

import 'package:flutter/material.dart';

import '../services/p22_admin_signals.dart';

/// Presentation only. No provider credentials, publishing or server commands.
class P22MaintenancePanel extends StatefulWidget {
  const P22MaintenancePanel({super.key, required this.signals});
  final P22AdminSignals signals;

  @override
  State<P22MaintenancePanel> createState() => _P22MaintenancePanelState();
}

class _P22MaintenancePanelState extends State<P22MaintenancePanel> {
  Timer? _timer;
  @override
  void initState() {
    super.initState();
    widget.signals.addListener(_changed);
    _syncTimer();
  }

  void _syncTimer() {
    if (widget.signals.maintenance?.startedAt != null) {
      _timer ??= Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    } else {
      _timer?.cancel();
      _timer = null;
    }
  }

  void _changed() {
    if (!mounted) return;
    _syncTimer();
    setState(() {});
  }

  @override
  void dispose() {
    widget.signals.removeListener(_changed);
    _timer?.cancel();
    super.dispose();
  }

  String _duration(Duration value) {
    final seconds = value.isNegative ? 0 : value.inSeconds;
    return [seconds ~/ 3600, seconds ~/ 60 % 60, seconds % 60]
        .map((v) => v.toString().padLeft(2, '0')).join(':');
  }

  String _time(DateTime? value) {
    if (value == null) return 'Не указано';
    return value.toLocal().toString().substring(0, 16);
  }

  @override
  Widget build(BuildContext context) {
    final signals = widget.signals;
    if (!signals.available || signals.accessDenied) return const SizedBox.shrink();
    final status = signals.maintenance, now = signals.clock();
    final start = status?.startedAt, end = status?.plannedEndAt;
    final elapsed = start == null ? null : now.difference(start);
    final planned = start == null || end == null ? null : end.difference(start);
    final fraction = elapsed == null || planned == null || planned.inSeconds <= 0
        ? null : (elapsed.inSeconds / planned.inSeconds).clamp(0.0, 1.0).toDouble();
    final overdue = signals.maintenanceOverdue;
    final color = overdue ? const Color(0xffff2868) : const Color(0xffffe34d);
    final observed = status?.observedAtMs;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.build_circle_outlined, color: color),
            const SizedBox(width: 8),
            const Expanded(child: Text('Технические работы', style: TextStyle(fontWeight: FontWeight.w700))),
          ]),
          if (status == null)
            const Text('Нет подтверждённого активного события')
          else ...[
            Text(switch(status.mode) {
              'DRAINING' => 'Подготовка: новые операции не принимаются',
              'MAINTENANCE' => 'Обмен приостановлен (последний ответ)',
              _ => 'Последний ответ: технические работы',
            }, style: TextStyle(color: color)),
            Text('Начало: '+_time(start)),
            Text('Плановое завершение: '+_time(end)),
            if (elapsed != null) Text('Прошло: '+_duration(elapsed)),
            if (planned != null) Text('Запланировано: '+_duration(planned)),
            if (fraction != null) LinearProgressIndicator(
              value: fraction,
              color: overdue ? const Color(0xffff2868) :
                  fraction >= .8 ? const Color(0xffffe34d) : const Color(0xffa6ff44),
            ),
            if (overdue) Text('Плановый срок истёк; возобновление не подтверждено', style: TextStyle(color: color)),
            Text('Последний ответ: '+(observed == null ? 'время неизвестно' : _time(DateTime.fromMillisecondsSinceEpoch(observed)))),
            if (now.millisecondsSinceEpoch >= status.retryAtMs)
              const Text('Состояние требует подтверждения при следующем обмене'),
          ],
          const Divider(),
          OutlinedButton.icon(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => const _NoticePreview(),
            ),
            icon: const Icon(Icons.preview_outlined),
            label: const Text('Предпросмотр объявления'),
          ),
          const Text('Управление запуском и публикацией пока недоступно. Предпросмотр не отправляет запись.'),
        ]),
      ),
    );
  }
}

class _NoticePreview extends StatefulWidget {
  const _NoticePreview();
  @override
  State<_NoticePreview> createState() => _NoticePreviewState();
}

class _NoticePreviewState extends State<_NoticePreview> {
  final _title = TextEditingController(text: 'Технические работы');
  final _comment = TextEditingController();
  int _minutes = 15;
  bool _illustration = true;

  @override
  void dispose() {
    _title.dispose();
    _comment.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Шаблон срочного объявления'),
      content: SingleChildScrollView(child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(controller: _title, maxLength: 100,
            decoration: const InputDecoration(labelText: 'Заголовок'),
            onChanged: (_) => setState(() {})),
          DropdownButtonFormField<int>(
            initialValue: _minutes,
            decoration: const InputDecoration(labelText: 'Плановая длительность'),
            items: [5,15,30,60,120,240].map((v) =>
              DropdownMenuItem(value: v, child: Text('$v мин'))).toList(),
            onChanged: (v) { if (v != null) setState(() => _minutes = v); },
          ),
          TextField(controller: _comment, maxLength: 500, maxLines: 2,
            decoration: const InputDecoration(labelText: 'Комментарий (необязательно)'),
            onChanged: (_) => setState(() {})),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            value: _illustration,
            title: const Text('Стандартная иллюстрация'),
            onChanged: (v) => setState(() => _illustration = v ?? true),
          ),
          const Divider(),
          if (_illustration) const Center(child: Icon(Icons.construction, size: 48)),
          Text(_title.text.trim().isEmpty ? 'Технические работы' : _title.text.trim(),
            style: const TextStyle(fontWeight: FontWeight.bold)),
          const Text('Ведётся обновление сервера. Синхронизация временно ограничена. Загруженные материалы остаются доступны.'),
          Text('Плановая продолжительность: $_minutes мин.'),
          const Text('Начало и окончание будут подставлены при запуске.'),
          if (_comment.text.trim().isNotEmpty) Text(_comment.text.trim()),
          const Text('Срочно · временная публикация · только предпросмотр'),
        ],
      )),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('Закрыть'))],
    );
  }
}
