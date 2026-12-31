import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import '../models/session_plan.dart' show newId;
import '../models/vitrine_config.dart';
import 'alchemist_work_queue.dart';

/// Negotiated v1 metadata transport. No production GAS6 route is assumed.
abstract interface class CatalogSnapshotTransport {
  Future<Map<String, dynamic>> head(String scope);
  Future<Map<String, dynamic>> snapshot(String scope, String id);
}

/// Metadata uses the EXISTING download job namespace/executor, not a new queue.
/// Caller must provide a server-verified account binding (never email/edition).
class CatalogSnapshotSync extends ChangeNotifier {
  CatalogSnapshotSync({
    required this.db,
    required this.transport,
    required this.owner,
    this.epoch,
    this.cacheDomain = 'catalog20',
    this.jobKind = 'catalogSnapshot20',
    this.deadline = const Duration(seconds: 30),
  });
  final Database db;
  final CatalogSnapshotTransport transport;
  final String? Function() owner;
  final int Function()? epoch;
  final String cacheDomain, jobKind;
  final Duration? deadline;
  Future<T> _bounded<T>(Future<T> value) =>
      deadline == null ? value : value.timeout(deadline!);
  String _key(String account, String scope) =>
      '$cacheDomain:${contentDigest([account, scope])}';

  /// Local-only, immediate lastGood read, with checksum revalidation on restart.
  Future<Map<String, dynamic>?> lastGood(String scope) async {
    final account = owner(), generation = epoch?.call();
    if (account == null) return null;
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: ['${_key(account, scope)}:current'],
    );
    if (account != owner() || generation != epoch?.call() || rows.isEmpty) {
      return null;
    }
    final value = Map<String, dynamic>.from(
      jsonDecode(rows.single['value'] as String),
    );
    verify(value['head'], value['snapshot'], scope);
    return value;
  }

  Future<String> request(String scope, AlchemistWorkQueue queue) async {
    final account = owner(), generation = epoch?.call();
    if (account == null) throw const FormatException('WAITING_AUTH');
    final name =
        'alchemist_download:$account:$cacheDomain:${contentDigest(scope)}';
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [name],
      );
      if (rows.isNotEmpty) {
        final old = jsonDecode(rows.single['value'] as String);
        // Coalesce even after process death. USER_PAUSED is never auto-resumed.
        if (!const [
          'complete',
          'failed',
          'failed_permanent',
          'cancelled',
        ].contains(old['_work']?['phase'])) {
          return;
        }
      }
      if (account != owner() || generation != epoch?.call()) {
        throw const FormatException('ACCOUNT_CHANGED');
      }
      final row = <String, dynamic>{
        'ownerBinding': account,
        'download': {'kind': jobKind, 'scope': scope, 'intentId': newId()},
      };
      row['_work'] = initialQueuedWork(row, account);
      await tx.insert('app_settings', {
        'name': name,
        'value': jsonEncode(row),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    });
    // Dispatch existing pump, but don't override a deliberate user pause.
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [name],
    );
    final work = jsonDecode(rows.single['value'] as String)['_work'];
    if (account == owner() &&
        generation == epoch?.call() &&
        work['phase'] == 'queued') {
      await queue.enqueue(name);
    }
    return name;
  }

  Future<void> execute(Map<String, dynamic> row, bool Function() stop) async {
    final account = owner(),
        generation = epoch?.call(),
        scope = row['download']['scope'] as String;
    bool invalid() =>
        stop() ||
        account == null ||
        account != owner() ||
        generation != epoch?.call() ||
        row['ownerBinding'] != account;
    if (invalid()) throw const FormatException('ACCOUNT_CHANGED');
    final key = _key(account!, scope);
    final head = await _bounded(transport.head(scope));
    if (invalid()) throw const FormatException('ACCOUNT_CHANGED');
    if (head['schemaVersion'] != 1 ||
        head['scope'] != scope ||
        head['catalogRevision'] is! int ||
        head['catalogRevision'] < 1) {
      throw const FormatException('UNSUPPORTED_HEAD');
    }
    final old = await lastGood(scope);
    if (old != null &&
        head['catalogRevision'] < old['head']['catalogRevision']) {
      return;
    }
    if (old != null &&
        head['catalogRevision'] == old['head']['catalogRevision']) {
      if (head['snapshotHash'] != old['head']['snapshotHash'] ||
          head['snapshotId'] != old['head']['snapshotId']) {
        throw const FormatException('REVISION_CONFLICT');
      }
      return; // unchanged HEAD: exactly zero full snapshot requests.
    }
    final snapshot = await _bounded(transport.snapshot(scope, head['snapshotId'] as String));
    verify(head, snapshot, scope);
    if (invalid()) throw const FormatException('ACCOUNT_CHANGED');
    final value = jsonEncode({'head': head, 'snapshot': snapshot});
    // Prepared bytes survive interruption; no file/library/SessionRun mutation.
    await db.insert('app_settings', {
      'name': '$key:prepared:${head['snapshotHash']}',
      'value': value,
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    var changed = false;
    await db.transaction((tx) async {
      if (invalid()) throw const FormatException('ACCOUNT_CHANGED');
      final current = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: ['$key:current'],
      );
      if (current.isNotEmpty) {
        final latest = jsonDecode(current.single['value'] as String);
        final latestHead = latest['head'];
        if (latestHead['catalogRevision'] == head['catalogRevision'] &&
            (latestHead['snapshotHash'] != head['snapshotHash'] ||
                latestHead['snapshotId'] != head['snapshotId'])) {
          throw const FormatException('REVISION_CONFLICT');
        }
        if (latestHead['catalogRevision'] >= head['catalogRevision']) {
          return;
        }
      }
      await tx.insert('app_settings', {
        'name': '$key:current',
        'value': value,
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      changed = true;
    });
    if (changed && !invalid()) {
      notifyListeners(); // one CatalogChanged per commit.
    }
  }

  static void verify(Map head, Map snapshot, String scope) {
    if (head['schemaVersion'] != 1 ||
        snapshot['schemaVersion'] != 1 ||
        snapshot['scope'] != scope ||
        head['scope'] != scope ||
        head['catalogRevision'] != snapshot['catalogRevision'] ||
        contentDigest(snapshot) != head['snapshotHash'] ||
        head['snapshotId'] != 'sha256-${head['snapshotHash']}') {
      throw const FormatException('SNAPSHOT_VERIFY_FAILED');
    }
    if (snapshot['vitrineConfig'] != null) {
      VitrineConfig.fromMap(snapshot['vitrineConfig']);
      if (snapshot['configRevision'] is! int ||
          snapshot['configRevision'] < 1) {
        throw const FormatException('INVALID_CONFIG_REVISION');
      }
    }
    final items = snapshot['items'] as List;
    final exact = <String, Map>{};
    final logical = <String>{};
    for (final raw in items) {
      final r = raw as Map;
      final key = '${r['contentId']}:${r['revisionId']}';
      if (r['contentId'] is! String ||
          r['revisionId'] is! String ||
          !RegExp(r'^[a-f0-9]{64}$').hasMatch(r['sha256'] as String? ?? '') ||
          exact.containsKey(key) ||
          !logical.add(r['contentId'] as String)) {
        throw const FormatException('INVALID_ITEM');
      }
      exact[key] = r;
    }
    final visited = <String>{}, visiting = <String>{};
    void visit(String key) {
      if (visiting.contains(key)) {
        throw const FormatException('DEPENDENCY_CYCLE');
      }
      if (!visited.add(key)) return;
      visiting.add(key);
      for (final ref in exact[key]!['dependencies'] as List) {
        final dep = '${ref['contentId']}:${ref['revisionId']}';
        if (exact[dep]?['sha256'] != ref['sha256']) {
          throw const FormatException('MISSING_EXACT_DEPENDENCY');
        }
        visit(dep);
      }
      visiting.remove(key);
    }

    for (final key in exact.keys) {
      visit(key);
    }
  }
}

/// C-A A1/B3: pure audio-projection helpers. They neither negotiate v2 nor
/// grant access, cache authority, install readiness or a parent receipt.
/// The existing strict v1 transport/cache above is deliberately unchanged.
Map<String, dynamic> _caMap(Object? value, List<String> keys, String code) {
  if (value is! Map ||
      value.length != keys.length ||
      !keys.every(value.containsKey)) {
    throw FormatException(code);
  }
  return Map<String, dynamic>.from(value);
}

final _caId = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
final _caSha = RegExp(r'^[a-f0-9]{64}$');
final _caAudio = RegExp(r'^audio/(mpeg|mp4|aac|wav|ogg)$');
final _caCover = RegExp(r'^image/(png|jpeg|webp)$');
bool _caMatches(Object? value, RegExp pattern) =>
    value is String && pattern.hasMatch(value);
const _caRefFields = ['type', 'logicalId', 'revisionId', 'sha256'];

String _caRefKey(Object? raw) {
  final r = _caMap(raw, _caRefFields, 'PROJECTION_REF_INVALID');
  if (!const ['track', 'module', 'program', 'course'].contains(r['type']) ||
      !_caMatches(r['logicalId'], _caId) ||
      !_caMatches(r['revisionId'], _caId) ||
      !_caMatches(r['sha256'], _caSha)) {
    throw const FormatException('PROJECTION_REF_INVALID');
  }
  // All tuple fields are restricted ASCII; JSON array order equals tuple
  // code-unit order, while dependency arrays retain executable order.
  return jsonEncode(_caRefFields.map((k) => r[k]).toList());
}

Map<String, Map<String, dynamic>> _caDescriptors(
  List files, {
  bool sorted = false,
}) {
  if (files.length > 16384) throw const FormatException('SNAPSHOT_LIMIT');
  final result = <String, Map<String, dynamic>>{};
  String? previous;
  for (final raw in files) {
    final f = _caMap(raw, const ['sha256', 'byteLength', 'mime'],
        'PROJECTION_DESCRIPTOR_INVALID');
    final bytes = f['byteLength'];
    if (!_caMatches(f['sha256'], _caSha) ||
        bytes is! int ||
        bytes <= 0 ||
        bytes > 512 * 1024 * 1024 ||
        !(_caMatches(f['mime'], _caAudio) || _caMatches(f['mime'], _caCover))) {
      throw const FormatException('PROJECTION_DESCRIPTOR_INVALID');
    }
    final sha = f['sha256'] as String;
    if (result.containsKey(sha) ||
        sorted && previous != null && previous.compareTo(sha) >= 0) {
      throw const FormatException('PROJECTION_DESCRIPTOR_CONFLICT');
    }
    result[sha] = f;
    previous = sha;
  }
  return result;
}

Map<String, dynamic> catalogProjectionAudioClosure(
  Object? root,
  List nodes,
  List files,
) {
  if (nodes.length > 4096) throw const FormatException('SNAPSHOT_LIMIT');
  final descriptors = _caDescriptors(files, sorted: true);
  final index = <String, Map<String, dynamic>>{};
  final identities = <String>{};
  for (final raw in nodes) {
    final n = _caMap(raw,
        const ['ref', 'dependencies', 'fileSha256', 'subgraphHash', 'card'],
        'PROJECTION_NODE_INVALID');
    final dependencies = n['dependencies'];
    final card = n['card'];
    final file = n['fileSha256'];
    if (dependencies is! List ||
        !_caMatches(n['subgraphHash'], _caSha) ||
        !(file == null || _caMatches(file, _caSha)) ||
        card is! Map ||
        !card.containsKey('coverSha256')) {
      throw const FormatException('PROJECTION_NODE_INVALID');
    }
    final key = _caRefKey(n['ref']);
    final ref = n['ref'] as Map;
    final id = jsonEncode(_caRefFields.take(3).map((k) => ref[k]).toList());
    if (index.containsKey(key) || !identities.add(id)) {
      throw const FormatException('PROJECTION_NODE_CONFLICT');
    }
    index[key] = n;
    for (final d in dependencies) {
      _caRefKey(d);
    }
    if (file != null && !_caMatches(descriptors[file]?['mime'], _caAudio)) {
      throw const FormatException('PROJECTION_AUDIO_DESCRIPTOR');
    }
    final cover = card['coverSha256'];
    if (cover != null &&
        (!_caMatches(cover, _caSha) ||
            !_caMatches(descriptors[cover]?['mime'], _caCover))) {
      throw const FormatException('PROJECTION_COVER_DESCRIPTOR');
    }
  }
  final visiting = <String>{}, audio = <String>{};
  final heights = <String, int>{};
  int visit(Object? ref, int depth) {
    if (depth > 64) throw const FormatException('SNAPSHOT_LIMIT');
    final key = _caRefKey(ref), n = index[key];
    if (n == null) throw const FormatException('MISSING_EXACT_DEPENDENCY');
    if (visiting.contains(key)) {
      throw const FormatException('DEPENDENCY_CYCLE');
    }
    final old = heights[key];
    if (old != null) {
      if (depth + old - 1 > 64) throw const FormatException('SNAPSHOT_LIMIT');
      return old;
    }
    visiting.add(key);
    var height = 1;
    for (final d in n['dependencies'] as List) {
      final child = 1 + visit(d, depth + 1);
      if (child > height) height = child;
    }
    if (n['fileSha256'] != null) audio.add(n['fileSha256'] as String);
    visiting.remove(key);
    heights[key] = height;
    return height;
  }

  visit(root, 1);
  final keys = heights.keys.toList()..sort();
  final hashes = audio.toList()..sort();
  final reachable = [
    for (final sha in hashes) Map<String, dynamic>.from(descriptors[sha]!),
  ];
  final graph = {
    'root': Map<String, dynamic>.from(root as Map),
    'nodes': [
      for (final key in keys)
        {
          'ref': Map<String, dynamic>.from(index[key]!['ref'] as Map),
          'dependencies': [
            for (final d in index[key]!['dependencies'] as List)
              Map<String, dynamic>.from(d as Map),
          ],
          'fileSha256': index[key]!['fileSha256'],
        },
    ],
    'files': reachable,
  };
  return {
    'subgraphHash': contentDigest(graph),
    'files': reachable,
    'requiredBytes': reachable.fold<int>(
        0, (sum, f) => sum + (f['byteLength'] as int)),
  };
}

Map<String, dynamic> verifyCatalogProjectionAudioClosure(
  Object? root,
  List nodes,
  List files,
  String expectedHash,
) {
  if (!_caMatches(expectedHash, _caSha)) {
    throw const FormatException('PROJECTION_SUBGRAPH_HASH');
  }
  final result = catalogProjectionAudioClosure(root, nodes, files);
  final node = nodes.firstWhere(
      (n) => _caRefKey((n as Map)['ref']) == _caRefKey(root)) as Map;
  if (result['subgraphHash'] != expectedHash ||
      node['subgraphHash'] != expectedHash) {
    throw const FormatException('PROJECTION_SUBGRAPH_HASH');
  }
  return result;
}

/// The optional index must already be verified for the current owner and
/// physical files. Null means unknown; this helper does not verify a file.
Map<String, int?> catalogProjectionBytes(
  List audioFiles, {
  List? verifiedOwnerFiles,
}) {
  final required = _caDescriptors(audioFiles);
  if (required.values.any((f) => !_caMatches(f['mime'], _caAudio))) {
    throw const FormatException('PROJECTION_AUDIO_DESCRIPTOR');
  }
  final requiredBytes = required.values
      .fold<int>(0, (sum, f) => sum + (f['byteLength'] as int));
  if (verifiedOwnerFiles == null) {
    return {'requiredBytes': requiredBytes, 'localBytes': null, 'missingBytes': null};
  }
  final local = _caDescriptors(verifiedOwnerFiles);
  var localBytes = 0;
  for (final f in required.values) {
    final present = local[f['sha256']];
    if (present != null) {
      if (present['byteLength'] != f['byteLength'] ||
          present['mime'] != f['mime']) {
        throw const FormatException('PROJECTION_DESCRIPTOR_CONFLICT');
      }
      localBytes += f['byteLength'] as int;
    }
  }
  return {
    'requiredBytes': requiredBytes,
    'localBytes': localBytes,
    'missingBytes': requiredBytes - localBytes,
  };
}

/// A1 envelope/root binding only. This is not a full graph verifier or
/// authority check; it is never called by the existing v1 cache/transport.
/// Unknown legacy roots fail instead of inventing a model identity.
void verifyCatalogProjectionBindingV2(
  Map baseHead, Map baseSnapshot, Map head, Map snapshot,
) {
  const hf = ['schemaVersion','scope','catalogRevision','createdAt',
    'baseSnapshotId','snapshotId','snapshotHash'];
  const sf = ['schemaVersion','scope','catalogRevision','createdAt',
    'baseSnapshotId','items','nodes','files','categories','vitrineConfig','configRevision'];
  Never bad() => throw const FormatException('PROJECTION_BINDING_INVALID');
  bool safeInt(Object? v) => v is int && v.abs() <= 9007199254740991;
  bool canonical(Object? v) => v == null || v is String || v is bool || safeInt(v) ||
      v is List && v.every(canonical) ||
      v is Map && v.keys.every((k) => k is String) && v.values.every(canonical);
  _caMap(head, hf, 'PROJECTION_BINDING_INVALID');
  _caMap(snapshot, sf, 'PROJECTION_BINDING_INVALID');
  if (!canonical(head) || !canonical(snapshot) || !canonical(baseSnapshot) ||
      head['schemaVersion'] != 2 || snapshot['schemaVersion'] != 2 ||
      head['scope'] != 'client:public' || snapshot['scope'] != head['scope'] ||
      baseHead['schemaVersion'] != 1 || baseSnapshot['schemaVersion'] != 1 ||
      baseHead['scope'] != head['scope'] || baseSnapshot['scope'] != head['scope'] ||
      !safeInt(head['catalogRevision']) || head['catalogRevision'] < 1 ||
      [snapshot,baseHead,baseSnapshot].any((x)=>x['catalogRevision'] != head['catalogRevision']) ||
      head['createdAt'] is! String || DateTime.tryParse(head['createdAt'] as String) == null ||
      head['createdAt'] != snapshot['createdAt'] ||
      !_caMatches(baseHead['snapshotHash'], _caSha) ||
      baseHead['snapshotId'] != 'sha256-${baseHead['snapshotHash']}' ||
      contentDigest(baseSnapshot) != baseHead['snapshotHash'] ||
      head['baseSnapshotId'] != baseHead['snapshotId'] ||
      snapshot['baseSnapshotId'] != head['baseSnapshotId'] ||
      !_caMatches(head['snapshotHash'], _caSha) ||
      head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
      contentDigest(snapshot) != head['snapshotHash']) bad();
  CatalogSnapshotSync.verify(baseHead,baseSnapshot,'client:public');
  final items=snapshot['items'],nodes=snapshot['nodes'],categories=snapshot['categories'],
      files=snapshot['files'];
  if (items is! List || items.length > 256 || nodes is! List || nodes.length > 4096 ||
      categories is! List || categories.length > 256 || files is! List ||
      utf8.encode(canonicalContent({'source':'authoritative-sql','snapshot':snapshot})).length > 2*1024*1024) {
    throw const FormatException('SNAPSHOT_LIMIT');
  }
  _caDescriptors(files, sorted:true);
  if (snapshot['vitrineConfig'] == null) {
    if (snapshot['configRevision'] != null) bad();
  } else {
    if (!safeInt(snapshot['configRevision']) || snapshot['configRevision'] < 1 ||
        snapshot['configRevision'] != baseSnapshot['configRevision'] ||
        baseSnapshot['vitrineConfig'] == null ||
        contentDigest(snapshot['vitrineConfig']) != contentDigest(baseSnapshot['vitrineConfig'])) bad();
  }
  final categoryIds=<String>{};
  for(final raw in categories) {
    final c=_caMap(raw,const ['id','name','order'],'PROJECTION_BINDING_INVALID');
    if (!_caMatches(c['id'],_caId) || c['name'] is! String ||
        (c['name'] as String).trim().isEmpty || !safeInt(c['order']) ||
        !categoryIds.add(c['id'] as String)) bad();
  }
  final refs=<String>{};
  const cardFields=['title','annotation','description','durationMs','durationEstimate',
    'coverSha256','type','categoryIds','provenance','visibility'];
  for(final raw in nodes) {
    final n=_caMap(raw,const ['ref','dependencies','fileSha256','subgraphHash','card'],'PROJECTION_BINDING_INVALID');
    final deps=n['dependencies'];
    if (deps is! List || !_caMatches(n['subgraphHash'],_caSha) ||
        !(n['fileSha256']==null || _caMatches(n['fileSha256'],_caSha))) bad();
    final key=_caRefKey(n['ref']);
    final c=_caMap(n['card'],cardFields,'PROJECTION_BINDING_INVALID');
    final ids=c['categoryIds'];
    if(!refs.add(key) || c['type']!=(n['ref'] as Map)['type'] ||
        c['title'] is! String || (c['title'] as String).trim().isEmpty ||
        (c['title'] as String).length>160 || c['annotation'] is! String ||
        (c['annotation'] as String).length>400 || c['description'] is! String ||
        (c['description'] as String).length>2000 ||
        !(c['durationMs']==null || safeInt(c['durationMs']) && c['durationMs']>=0) ||
        c['durationEstimate'] is! bool ||
        !(c['coverSha256']==null || _caMatches(c['coverSha256'],_caSha)) ||
        ids is! List || ids.toSet().length!=ids.length ||
        ids.any((id)=>!categoryIds.contains(id))) bad();
    // Exact provenance/visibility semantics remain a P22 authority gate.
    for(final d in deps) {_caRefKey(d);}
  }
  final prior=<String,Map>{
    for(final raw in baseSnapshot['items'] as List)
      (raw as Map)['contentId'] as String:raw,
  };
  final roots=<String>{};
  if(items.length!=prior.length) bad();
  for(final raw in items){
    final r=_caMap(raw,const ['contentId','revisionId','sha256','packageClosureHash','node'],'PROJECTION_BINDING_INVALID');
    if(!_caMatches(r['contentId'],_caId)||!_caMatches(r['revisionId'],_caId)||
        !_caMatches(r['sha256'],_caSha)||!roots.add(r['contentId'] as String)||
        !(r['packageClosureHash']==null||_caMatches(r['packageClosureHash'],_caSha)))bad();
    final item=prior[r['contentId']];
    if(item==null||item['revisionId']!=r['revisionId']||item['sha256']!=r['sha256']||
        item['capsuleV2']?['closureHash']!=r['packageClosureHash']||
        !refs.contains(_caRefKey(r['node'])))bad();
    final roots0=item['capsuleV2']?['roots']??item['capsuleRoots'];
    Map<String,dynamic> model;
    if(roots0 is List&&roots0.length==1&&roots0.single is Map){
      final q=roots0.single as Map;
      model={'type':q['type']=='template'?'program':q['type'],'logicalId':q['logicalId'],
        'revisionId':q['revision'],'sha256':q['digest']};
    }else if(item['course'] is Map && const [1,2].contains(item['course']['schemaVersion'])){
      model={'type':'course','logicalId':item['contentId'],'revisionId':item['revisionId'],'sha256':item['sha256']};
    }else{
      throw const FormatException('PROJECTION_ROOT_UNBOUND');
    }
    if(_caRefKey(model)!=_caRefKey(r['node']))throw const FormatException('PROJECTION_ROOT_UNBOUND');
  }
}

/// Union of already verified audio closures. No disk/ACL/readiness proof.
Map<String,dynamic> catalogProjectionAudioUnion(List<List> closures){
  if(closures.length>256)throw const FormatException('SNAPSHOT_LIMIT');
  final union=<String,Map<String,dynamic>>{};
  var logicalBytes=0;
  for(final files in closures){
    for(final f in _caDescriptors(files).values){
      if(!_caMatches(f['mime'],_caAudio))throw const FormatException('PROJECTION_AUDIO_DESCRIPTOR');
      final sha=f['sha256'] as String,old=union[sha];
      if(old!=null&&(old['byteLength']!=f['byteLength']||old['mime']!=f['mime'])){
        throw const FormatException('PROJECTION_DESCRIPTOR_CONFLICT');
      }
      union[sha]=f;logicalBytes+=f['byteLength'] as int;
    }
    if(union.length>16384||logicalBytes>9007199254740991)throw const FormatException('SNAPSHOT_LIMIT');
  }
  final keys=union.keys.toList()..sort();
  final files=[for(final k in keys)union[k]!];
  return {'files':files,'requiredBytes':files.fold<int>(0,(sum,f)=>sum+(f['byteLength'] as int)),
    'logicalBytes':logicalBytes};
}

/// Verified projection data, not a local entitlement or install proof.
/// The live reader is separate from the existing v1 cache.
class VerifiedCatalogProjection {
  VerifiedCatalogProjection(Map baseHead, Map baseSnapshot, Map head, Map snapshot)
      : _data=Map<String,dynamic>.from(jsonDecode(canonicalContent({
          'baseHead':baseHead,'baseSnapshot':baseSnapshot,'head':head,'snapshot':snapshot})) as Map) {
    verifyCatalogProjectionBindingV2(this.baseHead,this.baseSnapshot,this.head,this.snapshot);
    final nodes=this.snapshot['nodes'] as List, files=this.snapshot['files'] as List;
    final byRef={for(final n in nodes) _caRefKey(n['ref']):n};
    final visited=<String>{};
    void walk(Object? ref){
      final k=_caRefKey(ref);
      if(!visited.add(k))return;
      final n=byRef[k];
      if(n==null)throw const FormatException('MISSING_EXACT_DEPENDENCY');
      for(final d in n['dependencies'] as List)walk(d);
    }
    for(final n in nodes){
      final card=n['card'] as Map;
      final isRoot=(this.snapshot['items'] as List).any((i)=>_caRefKey(i['node'])==_caRefKey(n['ref']));
      if(card['provenance']!=(isRoot?'P22_PUBLISHED':'P22_PUBLISHED_DEPENDENCY')||
          card['visibility']!=(isRoot?'public':'closure')){
        throw const FormatException('PROJECTION_CARD_AUTHORITY');
      }
      verifyCatalogProjectionAudioClosure(n['ref'],nodes,files,n['subgraphHash'] as String);
    }
    for(final i in this.snapshot['items'] as List)walk(i['node']);
    if(visited.length!=nodes.length)throw const FormatException('PROJECTION_ORPHAN');
  }
  final Map<String,dynamic> _data;
  Map<String,dynamic> _get(String key)=>Map<String,dynamic>.from(jsonDecode(canonicalContent(_data[key])) as Map);
  Map<String,dynamic> get baseHead=>_get('baseHead');
  Map<String,dynamic> get baseSnapshot=>_get('baseSnapshot');
  Map<String,dynamic> get head=>_get('head');
  Map<String,dynamic> get snapshot=>_get('snapshot');
}

/// Fresh R1 read of both exact versions; no cached v2 fallback and no implicit
/// retry into legacy. Caller supplies the authorized transport.
Future<VerifiedCatalogProjection> readCurrentProjection({
  required CatalogSnapshotTransport transport,
  required Future<Map<String,dynamic>> Function(String) headV2,
  required Future<Map<String,dynamic>> Function(String,String) snapshotV2,
  required String? Function() owner, required int Function() epoch,
}) async {
  const scope='client:public';
  final a=owner(),g=epoch();
  void check(){
    if(a==null||a=='public'||a!=owner()||g!=epoch()){
      throw const FormatException('ACCOUNT_CHANGED');
    }
  }
  check();
  final base=await transport.head(scope);check();
  final projection=await headV2(scope);check();
  if(projection['baseSnapshotId']!=base['snapshotId'])throw const FormatException('PROJECTION_BASE_CHANGED');
  final b=await transport.snapshot(scope,base['snapshotId'] as String);check();
  final p=await snapshotV2(scope,projection['snapshotId'] as String);check();
  final result=VerifiedCatalogProjection(base,b,projection,p);
  final current=await headV2(scope);check();
  if(canonicalContent(current)!=canonicalContent(projection))throw const FormatException('PROJECTION_BASE_CHANGED');
  return result;
}

/// Product projection card. A displayed descriptor is not a storage locator,
/// entitlement, install receipt or verified local cover.
class ProjectionCardView {
  ProjectionCardView(Map root,Map node,List nodes,List files,List categories,
      {List? verifiedOwnerFiles})
      : item=Map<String,dynamic>.from(root),
        card=Map<String,dynamic>.from(node['card'] as Map),
        audioFiles=List<Map<String,dynamic>>.from(
          verifyCatalogProjectionAudioClosure(root['node'],nodes,files,
            node['subgraphHash'] as String)['files'] as List) {
    final ids=card['categoryIds'] as List;
    categoryNames=List<String>.unmodifiable(
      categories.where((c)=>ids.contains(c['id'])).map((c)=>c['name'] as String));
    if(categoryNames.length!=ids.length)throw const FormatException('PROJECTION_CATEGORY_REQUIRED');
    final cover=card['coverSha256'];
    if(cover!=null){
      final d=files.where((f)=>f['sha256']==cover).single as Map;
      if(!_caMatches(d['mime'],_caCover))throw const FormatException('PROJECTION_COVER_DESCRIPTOR');
      coverDescriptor=Map<String,dynamic>.from(d);
    }
    sizes=Map<String,int?>.unmodifiable(catalogProjectionBytes(audioFiles,
      verifiedOwnerFiles:verifiedOwnerFiles));
  }
  final Map<String,dynamic> item,card;
  final List<Map<String,dynamic>> audioFiles;
  late final List<String> categoryNames;
  late final Map<String,int?> sizes;
  Map<String,dynamic>? coverDescriptor;
  bool matches({String query='',Set<String> categoryIds=const {},String? type}){
    final q=query.trim().toLowerCase();
    return (type==null||card['type']==type)&&
      (categoryIds.isEmpty||(card['categoryIds'] as List).any(categoryIds.contains))&&
      (q.isEmpty||['title','annotation','description'].any((k)=>(card[k] as String).toLowerCase().contains(q)));
  }
}

List<ProjectionCardView> projectionCards(VerifiedCatalogProjection projection,
    {List? verifiedOwnerFiles}){
  final p=projection.snapshot,nodes=p['nodes'] as List,files=p['files'] as List,
      categories=(p['categories'] as List).toList();
  categories.sort((a,b){
    final n=(a['order'] as int).compareTo(b['order'] as int);
    return n==0?(a['id'] as String).compareTo(b['id'] as String):n;
  });
  final index={for(final n in nodes)_caRefKey(n['ref']):n};
  return List.unmodifiable([
    for(final i in p['items'] as List)
      ProjectionCardView(i as Map,index[_caRefKey(i['node'])] as Map,nodes,files,categories,
        verifiedOwnerFiles:verifiedOwnerFiles)
  ]);
}
Map<String,dynamic> projectionLibraryTotals(List<ProjectionCardView> cards)=>
    catalogProjectionAudioUnion(cards.map((c)=>c.audioFiles).toList());

String projectionDurationLabel(Object? ms,bool estimate) {
  if(ms is! int||ms<0)return 'Длительность неизвестна';
  final seconds=ms~/1000,minutes=seconds~/60,remainder=seconds%60;
  return (estimate?'≈ ':'')+minutes.toString()+' мин '+remainder.toString()+' с';
}

String projectionBytesLabel(int? bytes) {
  if(bytes==null)return 'неизвестно';
  if(bytes<0)throw const FormatException('PROJECTION_BYTES');
  if(bytes<1024)return bytes.toString()+' Б';
  if(bytes<1024*1024)return (bytes/1024).toStringAsFixed(1)+' КиБ';
  if(bytes<1024*1024*1024)return (bytes/(1024*1024)).toStringAsFixed(1)+' МиБ';
  return (bytes/(1024*1024*1024)).toStringAsFixed(2)+' ГиБ';
}
