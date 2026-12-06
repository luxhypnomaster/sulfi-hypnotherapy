import 'dart:convert';

import 'package:crypto/crypto.dart';

/// Separate protocol22 canonical form. Protocol21's integer-only wire stays
/// unchanged. Ratings use at most3decimal places; integer doubles normalize.
String canonical22(Object? value) {
  Object? normalize(Object? v) {
    if (v is Map) {
      return {
        for (final k in v.keys.cast<String>().toList()..sort())
          k: normalize(v[k]),
      };
    }
    if (v is List) return v.map(normalize).toList();
    if (v is double) {
      if (!v.isFinite || (v * 1000 - (v * 1000).round()).abs() > .000001) {
        throw const FormatException('INVALID_CANONICAL22');
      }
      return v == v.truncateToDouble() ? v.toInt() : v;
    }
    return v;
  }

  return jsonEncode(normalize(value));
}

String digest22(Object? v) =>
    sha256.convert(utf8.encode(canonical22(v))).toString();

String ratingKey22(Map t) =>
    '${t['type']}:${t['contentId']}:${t['ratingEpochId']}';

void verifyRatings22(Map head, Map snapshot) {
  if (head['schemaVersion'] != 22 ||
      snapshot['schemaVersion'] != 22 ||
      head['scope'] != 'ratings:public' ||
      snapshot['scope'] != head['scope'] ||
      head['ratingsRevision'] is! int ||
      head['ratingsRevision'] < 1 ||
      head['ratingsRevision'] != snapshot['ratingsRevision'] ||
      head['ratingsSnapshotHash'] != digest22(snapshot) ||
      head['policyHash'] != snapshot['policyHash'] ||
      snapshot['items'] is! List) {
    throw const FormatException('RATINGS_VERIFY_FAILED');
  }
  final keys = <String>{};
  for (final raw in snapshot['items'] as List) {
    final s = raw as Map, t = s['target'] as Map;
    if (!['COURSE', 'PROGRAM', 'MODULE', 'TRACK'].contains(t['type']) ||
        !keys.add(ratingKey22(t))) {
      throw const FormatException('RATING_TARGET');
    }
    for (final name in ['consumerDirect', 'professionalDirect']) {
      final c = s[name] as Map, n = c['n'];
      if (n is! int ||
          n < 0 ||
          n == 0 && c['mean'] != null ||
          n > 0 && (c['mean'] is! num || c['mean'] < 1 || c['mean'] > 5) ||
          c['distribution'] is! List ||
          (c['distribution'] as List).length != 5 ||
          (c['distribution'] as List).any((v) => v is! int || v < 0) ||
          (c['distribution'] as List).fold<int>(0, (a, b) => a + (b as int)) !=
              n) {
        throw const FormatException('RATING_COHORT');
      }
    }
    // No production coefficients are approved in22. Experimental scores never
    // enter a client-facing overlay, even if a malicious peer supplies a hash.
    if (s['weighted']?['policyHash'] != head['policyHash'] ||
        s['weighted']?['status'] != 'NOT_CALIBRATED' ||
        s['weighted']?['value'] != null) {
      throw const FormatException('UNAPPROVED_WEIGHTED_RATING');
    }
  }
}

String directLabel22(Map? cohort) {
  if (cohort == null || cohort['n'] == 0 || cohort['mean'] == null) {
    return 'Нет оценок';
  }
  return '${(cohort['mean'] as num).toStringAsFixed(1).replaceAll('.', ',')} · N=${cohort['n']}${cohort['n'] == 1 ? ' · предварительно' : ''}';
}

/// Public MVP threshold. Unknown snapshot/cohort is not a zero-vote cohort.
String publicOverallLabel22(Map? cohort, {bool stale = false}) {
  if (cohort == null || cohort['n'] is! int || cohort['n'] < 0) {
    return 'Нет данных';
  }
  final n = cohort['n'] as int;
  if (n == 0) return 'Нет оценок';
  if (n < 5) {
    return 'Недостаточно оценок';
  }
  final mean = cohort['mean'];
  if (mean is! num || !mean.isFinite || mean < 1 || mean > 5) return 'Нет данных';
  return '${mean.toStringAsFixed(1).replaceAll('.', ',')} · N=$n';
}

/// C-A A5a: strict candidate consumer for a separately admitted v2 overall
/// program rating. The current v1 reader and publicOverallLabel22 stay intact.
/// No authority, transport, cache, or inferred component votes.
class ProgramOverallRatingV2 {
  const ProgramOverallRatingV2._(
      this.programId, this.epoch, this.revision, this.count, this.scoreSum,
      this.detailState);
  final String programId, epoch, detailState;
  final int revision, count, scoreSum;

  factory ProgramOverallRatingV2.verify(
    Map<String, dynamic> rating,
    String ratingHash, {
    required String expectedProgramId,
    required String expectedEpoch,
  }) {
    const common = [
      'schemaVersion', 'scope', 'programId', 'ratingEpochId', 'ratingRevision',
      'state', 'detailState', 'distribution', 'cohorts',
    ];
    final state = rating['state'], revision = rating['ratingRevision'];
    final keys = [...common, if (state == 'VISIBLE') ...['count', 'scoreSum']];
    final id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
    if (rating.length != keys.length ||
        !keys.every(rating.containsKey) ||
        rating['schemaVersion'] != 2 ||
        rating['scope'] != 'client:public' ||
        rating['programId'] != expectedProgramId ||
        rating['ratingEpochId'] != expectedEpoch ||
        !id.hasMatch(expectedProgramId) || !id.hasMatch(expectedEpoch) ||
        revision is! int || revision < 1 || revision > 9007199254740991 ||
        !const ['VISIBLE', 'NO_RATINGS'].contains(state) ||
        !const ['SUPPRESSED', 'UNAVAILABLE'].contains(rating['detailState']) ||
        rating['distribution'] != null ||
        rating['cohorts'] != null ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(ratingHash) ||
        digest22(rating) != ratingHash) {
      throw const FormatException('RATING_V2_VERIFY_FAILED');
    }
    final count = state == 'NO_RATINGS' ? 0 : rating['count'];
    final sum = state == 'NO_RATINGS' ? 0 : rating['scoreSum'];
    if (count is! int || sum is! int ||
        (state == 'VISIBLE' && count < 1) ||
        count > 1801439850948198 ||
        sum < count || sum > 5 * count) {
      throw const FormatException('RATING_V2_AGGREGATE_INVALID');
    }
    return ProgramOverallRatingV2._(
        expectedProgramId, expectedEpoch, revision, count, sum,
        rating['detailState'] as String);
  }

  double? get mean => count == 0 ? null : scoreSum / count;
  String get label => count == 0
      ? 'Нет оценок'
      : "${mean!.toStringAsFixed(1).replaceAll('.', ',')} · N=$count"
          "${count == 1 ? ' · предварительно' : ''}";
}

/// Unknown is distinct from a verified zero-vote aggregate.
String publicOverallLabelV2(ProgramOverallRatingV2? rating) =>
    rating?.label ?? 'Нет данных';
