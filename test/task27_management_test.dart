import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/ui/diary_home.dart';

void main() {
  test('Management signal preserves stale red and rejects legacy green without measurements', () {
    final now = DateTime.utc(2026, 11, 29, 18);
    Map<String, dynamic> overview(int minutes, {String? first}) => {
      'updatedAt': now.subtract(Duration(minutes: minutes)).toIso8601String(),
      'sections': List.generate(
        7,
        (index) => {'state': index == 0 ? first ?? 'healthy' : 'healthy'},
      ),
    };
    expect(ManagementSignal.fromOverview(null, now), ManagementSignal.unknown);
    expect(
      ManagementSignal.fromOverview(overview(59), now),
      ManagementSignal.unknown,
    );
    expect(
      ManagementSignal.fromOverview(overview(60), now),
      ManagementSignal.unknown,
    );
    expect(
      ManagementSignal.fromOverview(overview(0, first: 'unknown'), now),
      ManagementSignal.unknown,
    );
    expect(
      ManagementSignal.fromOverview(overview(120, first: 'problem'), now),
      ManagementSignal.problem,
    );
  });
}
