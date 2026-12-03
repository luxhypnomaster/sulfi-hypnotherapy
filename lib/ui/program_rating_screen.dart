import 'package:flutter/material.dart';

import '../models/session_plan.dart';
import '../services/feedback22_store.dart';

/// MVP program-only assessment. No component scores, free text, medical
/// claims or separate per-answer sharing toggle.
class ProgramRatingScreen extends StatefulWidget {
  const ProgramRatingScreen({super.key, required this.store, required this.run});
  final Feedback22Store store;
  final SessionRun run;
  @override
  State<ProgramRatingScreen> createState() => _ProgramRatingScreenState();
}

class _ProgramRatingScreenState extends State<ProgramRatingScreen> {
  static const questions = {
    'immersion': 'Насколько глубоко вам удалось погрузиться в процесс?',
    'comfort': 'Насколько комфортно вы чувствовали себя во время программы?',
    'result': 'Насколько изменилось ваше состояние в желаемую сторону?',
    'overall': 'Насколько вам понравилась программа?',
  };
  final answers = <String, int?>{};
  late final String? owner;
  late final int generation;
  bool busy = true, saved = false;
  String? error, _savedState;
  bool get sameAccount => widget.store.matches(owner, generation);

  @override
  void initState() {
    super.initState();
    owner = widget.store.owner();
    generation = widget.store.generation;
    load();
  }

  Future<void> load() async {
    try {
      final record = await widget.store.loadProgramAssessment(widget.run.id);
      if (!mounted || !sameAccount) return;
      if (record != null) {
        final values = record['answers'] as Map;
        for (final k in questions.keys) {
          answers[k] = values[k] as int?;
        }
        _savedState = record['state'] as String?;
        saved = true;
      }
    } catch (_) {
      if (mounted) setState(() => error = 'Не удалось прочитать оценку.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> submit() async {
    if (busy || saved || !sameAccount || answers.values.every((v) => v == null)) return;
    setState(() { busy = true; error = null; });
    try {
      await widget.store.saveProgramAssessment(widget.run, answers);
      if (mounted && sameAccount) {
        Navigator.pop(context);
      }
    } catch (_) {
      if (mounted) setState(() => error = 'Оценка не сохранена. Можно повторить или пропустить.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Оценить программу')),
    body: !sameAccount
      ? const Center(child: Text('Аккаунт изменён.'))
      : ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(widget.run.snapshot.baseTemplateName ?? widget.run.name,
            style: Theme.of(context).textTheme.titleLarge),
          const Text('Ответьте на любые вопросы. Оценка субъективна и не является медицинским заключением.'),
          const SizedBox(height: 8),
          for (final q in questions.entries) ...[
            Text(q.value),
            Wrap(spacing: 4, children: [
              for (var n = 1; n <= 5; n++)
                ChoiceChip(
                  key: Key('program-rating-${q.key}-$n'),
                  label: Text('$n'),
                  selected: answers[q.key] == n,
                  onSelected: busy || saved ? null :
                    (selected) => setState(() => answers[q.key] = selected ? n : null),
                ),
              TextButton(
                key: Key('program-rating-${q.key}-skip'),
                onPressed: busy || saved ? null : () => setState(() => answers[q.key] = null),
                child: const Text('Пропустить'),
              ),
            ]),
            const SizedBox(height: 12),
          ],
          if (busy) const LinearProgressIndicator(),
          if (error != null) Text(error!),
          if (saved) Text(switch (_savedState) {
            'confirmed' => 'Оценка принята сервером.',
            'pending' => 'Оценка сохранена. Отправка в очереди.',
            'rejected' => 'Сервер отклонил оценку. Она сохранена на устройстве.',
            _ => 'Оценка сохранена на устройстве.',
          }),
          if (!saved) ...[
            Text(widget.store.clientEvents?.capture() != null
              ? 'Оценки сохраняются на устройстве. Для подтверждённого исполнения программы они также отправляются в рейтинг.'
              : 'Оценки сохраняются на устройстве.'),
            FilledButton(
              key: const Key('program-rating-save'),
              onPressed: busy || answers.values.every((v) => v == null) ||
                  widget.run.status != RunStatus.completed ? null : submit,
              child: const Text('Сохранить оценки'),
            ),
          ],
          TextButton(
            key: const Key('program-rating-skip'),
            onPressed: busy ? null : () => Navigator.pop(context),
            child: Text(saved ? 'Закрыть' : 'Пропустить всё'),
          ),
        ],
      ),
  );
}
