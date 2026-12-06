import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';

import '../models/session_plan.dart';
import 'session_engine.dart';
import 'session_controller.dart';
import 'session_transport.dart';

SessionAudioHandler? sessionAudioHandler;

class SessionAudioHandler extends BaseAudioHandler with SeekHandler {
  SessionAudioHandler(this.controller);
  final SessionController controller;
  SessionEngine? engine;
  String _publishedKey = "";
  int _publishedAt = 0;
  bool _lastActive = false;
  StreamSubscription<dynamic>? _noisy, _focus;
  AudioSession? _session;
  Future<SessionEngine> startSession({
    Future<void> Function(SessionRun)? beforePlayback,
  }) async {
    if (engine?.active ?? false) {
      if (beforePlayback != null) {
        throw StateError('Сначала завершите активную сессию.');
      }
      return engine!;
    }
    if (engine != null) {
      engine!.removeListener(_publish);
      await engine!.close();
    }
    engine = SessionEngine(
      controller: controller,
      transport: JustAudioSessionTransport(),
    );
    final startedEngine = engine!;
    startedEngine.addListener(_publish);
    final session = await AudioSession.instance;
    _session = session;
    await session.configure(const AudioSessionConfiguration.speech());
    await _noisy?.cancel();
    await _focus?.cancel();
    _noisy = session.becomingNoisyEventStream.listen((_) {
      unawaited(_pauseAudioRun(startedEngine, startedEngine.run?.id));
    });
    _focus = session.interruptionEventStream.listen((event) {
      if (event.begin) {
        unawaited(_pauseAudioRun(startedEngine, startedEngine.run?.id));
      }
    });
    if (!await session.setActive(true)) {
      throw StateError('Не удалось получить аудиофокус');
    }
    try {
      await engine!.start(beforePlayback: beforePlayback);
    } catch (_) {
      await session.setActive(false);
      rethrow;
    }
    _publish();
    return engine!;
  }

  void _publish() {
    final e = engine;
    if (e == null || e.run == null) return;
    final key =
        '${e.run!.id}:${e.run!.stepIndex}:${e.run!.phase}:${e.run!.status.name}';
    final now = DateTime.now().millisecondsSinceEpoch;
    if (key == _publishedKey && now - _publishedAt < 1000) return;
    final changed = key != _publishedKey;
    if (changed && e.active && !e.paused && e.run!.phase != 'audio') {
      unawaited(_holdFocus(e, e.run!.id));
    }
    _publishedKey = key;
    _publishedAt = now;
    if (_lastActive && !e.active) {
      unawaited(
        AudioSession.instance
            .then((s) => s.setActive(false))
            .catchError((Object _) => false),
      );
    }
    _lastActive = e.active;
    final item = e.step;
    mediaItem.add(
      MediaItem(
        id: e.run!.id,
        title: item?.title ?? 'Сессия завершена',
        album: 'Сульфи — Самогипноз',
        artist: e.run!.snapshot.plan.groupName(item?.groupId),
        duration: e.phaseDurationMs == null
            ? null
            : Duration(milliseconds: e.phaseDurationMs!),
      ),
    );
    // Keep READY/playing during silence too: service + partial wake lock stay alive.
    playbackState.add(
      playbackState.value.copyWith(
        controls: e.active
            ? [
                e.paused ? MediaControl.play : MediaControl.pause,
                MediaControl.stop,
              ]
            : [],
        systemActions: {
          MediaAction.play,
          MediaAction.pause,
          MediaAction.stop,
          if (e.canSeek) MediaAction.seek,
        },
        processingState: e.active
            ? AudioProcessingState.ready
            : AudioProcessingState.idle,
        playing: e.active && !e.paused,
        updatePosition: Duration(milliseconds: e.phasePositionMs),
        bufferedPosition: Duration(milliseconds: e.phasePositionMs),
      ),
    );
  }

  bool _isCurrentAudioRun(SessionEngine captured, String? runId) =>
      identical(engine, captured) &&
      audioRunEventMatches22(runId, captured.run?.id, active: captured.active);

  Future<void> _pauseAudioRun(SessionEngine captured, String? runId) async {
    // Real focus loss/noisy still pauses the active run. A delayed callback
    // belonging to a replaced run must not pause the replacement.
    if (!_isCurrentAudioRun(captured, runId)) return;
    await captured.pause();
    if (_isCurrentAudioRun(captured, runId)) _publish();
  }

  Future<void> _holdFocus(SessionEngine captured, String runId) async {
    if (!_isCurrentAudioRun(captured, runId) || captured.paused) return;
    final session = _session;
    try {
      if (session != null &&
          !await session.setActive(true) &&
          _isCurrentAudioRun(captured, runId) &&
          !captured.paused) {
        await _pauseAudioRun(captured, runId);
      }
    } catch (_) {
      if (_isCurrentAudioRun(captured, runId)) {
        await _pauseAudioRun(captured, runId);
      }
    }
  }

  @override
  Future<void> play() async {
    await engine?.resume();
    _publish();
  }

  @override
  Future<void> pause() async {
    await engine?.pause();
    _publish();
  }

  @override
  Future<void> seek(Duration position) async {
    await engine?.seek(position);
    _publishedAt = 0;
    _publish();
  }

  @override
  Future<void> stop() async {
    await engine?.interrupt();
    _publish();
    await super.stop();
  }

  @override
  Future<void> onTaskRemoved() async {
    /* media service continues; force-stop is recovered from checkpoints */
  }
}

/// Source-only active-run guard; not an OS routing/DND guarantee.
bool audioRunEventMatches22(String? eventRunId, String? currentRunId,
        {required bool active}) =>
    active && eventRunId != null && eventRunId == currentRunId;
