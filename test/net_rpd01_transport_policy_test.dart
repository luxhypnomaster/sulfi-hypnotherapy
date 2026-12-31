import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/net_transport_policy.dart';

void main() {
  test('only proven pre-request connection failure allows alternate transport', () {
    for (final mode in NetTransportMode.values) {
      final policy = NetTransportPolicy(mode);
      expect(NetTransportMode.parse(mode.wire), mode);
      for (final stage in NetFailureStage.values) {
        for (final allowed in [false, true]) {
          for (final noBytes in [false, true]) {
            expect(
              policy.canSwitch(stage: stage, networkAllowed: allowed,
                provenNoRequestBytes: noBytes),
              mode == NetTransportMode.auto &&
                  allowed && noBytes && stage == NetFailureStage.connect,
            );
          }
        }
      }
    }
  });
  test('default is HTTPS only; forced Iroh does not select HTTPS', () {
    expect(NetTransportMode.parse(null), NetTransportMode.httpsOnly);
    expect(const NetTransportPolicy(NetTransportMode.httpsOnly).irohEnabled, false);
    expect(const NetTransportPolicy(NetTransportMode.irohOnly).initial, NetTransport.iroh);
  });
}
