import 'dart:typed_data';
import 'package:flutter/services.dart';

/// Experimental raw stream. No origin or credentials cross this channel.
class IrohStreamChannel {
  IrohStreamChannel._(this._channel, this._id);
  final MethodChannel _channel;
  final int _id;
  bool _closed = false;
  bool _finished = false;

  static Future<IrohStreamChannel> open({
    MethodChannel channel = const MethodChannel('ru.sulfi/iroh_stream'),
  }) async {
    final id = await channel.invokeMethod<int>('open');
    if (id == null) throw StateError('NET_IROH_OPEN');
    return IrohStreamChannel._(channel, id);
  }

  Future<void> write(Uint8List bytes) async {
    if (_closed || _finished) throw StateError('NET_IROH_CLOSED');
    if (bytes.length > 65536) throw ArgumentError('NET_IROH_CHUNK');
    await _channel.invokeMethod<void>('write', {'id': _id, 'bytes': bytes});
  }

  Future<Uint8List> read() async {
    if (_closed) throw StateError('NET_IROH_CLOSED');
    final bytes = await _channel.invokeMethod<Uint8List>('read', {'id': _id});
    if (bytes == null || bytes.length > 65536) throw StateError('NET_IROH_READ');
    return bytes;
  }

  Future<void> finish() async {
    if (_closed || _finished) return;
    _finished = true;
    await _channel.invokeMethod<void>('finish', {'id': _id});
  }

  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    await _channel.invokeMethod<void>('close', {'id': _id});
  }
}
