import 'dart:convert';

import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'p22_catalog_metadata.dart';
import 'p22_metadata_journal.dart';
import 'p22_staging_client.dart';
import 'catalog_snapshot_sync.dart';

typedef P22BatchRpc = Future<Map<String, dynamic>> Function(Map<String, dynamic>);
typedef P22BatchCompletion = ({P22MetadataCatalog catalog, bool matchesReadback});
const p22BatchFields = {'authorDisplayName', 'categoryIds', 'tags', 'language'};
final _sha = RegExp(r'^[a-f0-9]{64}$');
final _id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
bool _validSha(Object? value) => value is String && _sha.hasMatch(value);
bool _same(Object? a, Object? b) => canonicalContent(a) == canonicalContent(b);

class P22MetadataBatch {
  P22MetadataBatch(this.snapshotId, Iterable<P22MetadataEdit> edits)
      : edits = List.unmodifiable(edits.toList()..sort((a,b) => a.contentId.compareTo(b.contentId))) {
    if (!RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(snapshotId) ||
        this.edits.isEmpty || this.edits.length > 20 ||
        this.edits.map((e) => e.contentId).toSet().length != this.edits.length ||
        this.edits.any((e) => e.expectedCatalogRevision != revision)) {
      throw const FormatException('P22_METADATA_BATCH');
    }
  }

  factory P22MetadataBatch.fromSelection(P22MetadataCatalog catalog,
      Set<String> selected, Map<String, dynamic> patch) {
    if (patch.isEmpty || patch.keys.any((key) => !p22BatchFields.contains(key)) ||
        selected.isEmpty || selected.length > 20) {
      throw const FormatException('P22_METADATA_BATCH_SELECTION');
    }
    final items = catalog.items.where((item) => selected.contains(item['contentId'])).toList();
    if (items.length != selected.length) throw const FormatException('P22_METADATA_BATCH_SELECTION');
    return P22MetadataBatch(catalog.head['snapshotId'] as String,
      items.map((item) => P22MetadataEdit.fromItem(item,
        catalog.head['catalogRevision'] as int,
        {...p22MetadataFields(item, defaults: true), ...patch})));
  }

  final String snapshotId;
  final List<P22MetadataEdit> edits;
  int get revision => edits.first.expectedCatalogRevision;

  Map<String, dynamic> _target(P22MetadataEdit e) => {
    'contentId': e.contentId, 'revisionId': e.revisionId,
    'expectedMetadataRevisionId': e.expectedMetadataRevisionId,
    'metadata': e.metadata,
  };
  List<Map<String, dynamic>> get projected => [
    for (final e in edits) {..._target(e), 'sha256': e.sha256,
      'metadataRevisionId': e.metadataRevisionId,
      'changed': e.expectedMetadataRevisionId != e.metadataRevisionId},
  ];
  bool get changed => edits.any((e) => e.expectedMetadataRevisionId != e.metadataRevisionId);
  Map<String, dynamic> get body => {
    'scope': P22MetadataEdit.scope, 'expectedCatalogRevision': revision,
    'targets': edits.map(_target).toList(),
  };
  String validatePreview(Map raw) {
    final id = raw['previewId'];
    if (raw['source'] != 'authoritative-sql' || !_validSha(id) ||
        !_same(raw['preview'], {...body, 'snapshotId': snapshotId, 'targets': projected})) {
      throw const FormatException('P22_METADATA_BATCH_PREVIEW');
    }
    return id as String;
  }
}

class P22MetadataBatchIntent {
  P22MetadataBatchIntent(this.batch, this.previewId, this.requestId) {
    if (!_validSha(previewId) || !_id.hasMatch(requestId)) {
      throw const FormatException('P22_METADATA_BATCH_INTENT');
    }
  }
  final P22MetadataBatch batch;
  final String previewId, requestId;
  Map<String, dynamic> get body => {...batch.body, 'previewId': previewId, 'requestId': requestId};
  String encode() => canonicalContent({'body': body, 'snapshotId': batch.snapshotId,
    'sha256': batch.edits.map((e) => e.sha256).toList()});
  factory P22MetadataBatchIntent.decode(String encoded) {
    final raw = jsonDecode(encoded) as Map;
    final b = raw['body'] as Map;
    final targets = b['targets'] as List;
    final hashes = raw['sha256'] as List;
    if (b['scope'] != P22MetadataEdit.scope || hashes.length != targets.length) {
      throw const FormatException('P22_METADATA_BATCH_INTENT');
    }
    final edits = <P22MetadataEdit>[
      for (var i = 0; i < targets.length; i++) P22MetadataEdit(
        contentId: targets[i]['contentId'] as String,
        revisionId: targets[i]['revisionId'] as String,
        sha256: hashes[i] as String,
        expectedCatalogRevision: b['expectedCatalogRevision'] as int,
        expectedMetadataRevisionId: targets[i]['expectedMetadataRevisionId'] as String?,
        metadata: targets[i]['metadata'] as Map),
    ];
    final intent = P22MetadataBatchIntent(P22MetadataBatch(raw['snapshotId'] as String, edits),
      b['previewId'] as String, b['requestId'] as String);
    if (intent.encode() != encoded) throw const FormatException('P22_METADATA_BATCH_INTENT');
    return intent;
  }
  Map<String, dynamic> validateReceipt(Map raw) {
    final head = raw['head'], receipt = raw['receiptId'];
    if (raw['source'] != 'authoritative-sql' || raw['requestId'] != requestId ||
        receipt is! String || !RegExp(r'^catalog-metadata-batch:[a-f0-9]{64}$').hasMatch(receipt) ||
        !_same(raw['targets'], batch.projected) ||
        head is! Map || head['schemaVersion'] != 1 || head['scope'] != P22MetadataEdit.scope ||
        !_validSha(head['snapshotHash']) || head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
        head['catalogRevision'] != batch.revision + (batch.changed ? 1 : 0) ||
        (!batch.changed && head['snapshotId'] != batch.snapshotId)) {
      throw const FormatException('P22_METADATA_BATCH_RECEIPT');
    }
    return Map<String, dynamic>.from(head);
  }

  bool matchesReadback(P22MetadataCatalog catalog) => batch.edits.every((e) =>
    catalog.items.any((item) => item['contentId'] == e.contentId &&
      item['revisionId'] == e.revisionId && item['sha256'] == e.sha256 &&
      item['metadataRevisionId'] == e.metadataRevisionId &&
      _same(p22MetadataFields(item, defaults: true), e.metadata)));
}

/// Uses the existing P22 client's identity, authorized RPC and mutation journal.
class P22MetadataBatchService {
  P22MetadataBatchService(this.client, {required this.previewRpc, required this.applyRpc,
    required this.allowed});
  final P22StagingClient client;
  final P22BatchRpc previewRpc, applyRpc;
  final bool Function() allowed;
  bool _busy = false;

  (String, int) _binding() {
    final owner = client.owner();
    if (!allowed() || owner == null || owner == 'public') {
      throw AlchemistFailure.server(403, 'PUBLISH_DENIED');
    }
    return (owner, client.epoch());
  }
  void _check((String, int) binding) {
    if (!allowed() || (client.owner(), client.epoch()) != binding) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
  }
  P22MetadataJournal _journal((String, int) binding) =>
      P22MetadataJournal(client.db, P22StagingClient.host, binding.$1,
        () => _check(binding));

  Future<P22MetadataBatchIntent?> pending() async {
    final saved = await _journal(_binding()).read(P22MetadataCommand.batch);
    if(saved==null)return null;
    final value=jsonDecode(saved);
    if(value is Map && value['schemaVersion']==2){
      throw const FormatException('P22_PROJECTION_METADATA_PENDING');
    }
    return P22MetadataBatchIntent.decode(saved);
  }

  Future<Map<String,dynamic>> previewProjection(P22ProjectionMetadataBatch batch) async {
    client.requireProjectionEffects();
    final binding=_binding(),journal=_journal(binding);
    if(await journal.read(P22MetadataCommand.batch)!=null||
        await journal.read(P22MetadataCommand.single)!=null)throw const FormatException('P22_METADATA_PENDING');
    _check(binding);
    final raw=await previewRpc(batch.body);
    _check(binding);
    return batch.validatePreview(raw);
  }


  Future<P22ProjectionMetadataIntent?> pendingProjection() async {
    final saved=await _journal(_binding()).read(P22MetadataCommand.batch);
    if(saved==null)return null;
    final raw=jsonDecode(saved);
    if(raw is! Map||raw['schemaVersion']!=2)return null;
    return P22ProjectionMetadataIntent.decode(saved);
  }

  Future<VerifiedCatalogProjection> projectionReadback() => readCurrentProjection(
    transport:client,headV2:client.headV2,snapshotV2:client.snapshotV2,
    owner:client.owner,epoch:client.epoch);

  /// Same existing batch journal key: legacy and v2 cannot overlap.
  /// Unknown/denied/changed readback retains the exact command, including
  /// requestId; no automatic mutation retry and no v1 downgrade.
  Future<VerifiedCatalogProjection> applyProjection(P22ProjectionMetadataIntent intent) async {
    client.requireProjectionEffects();
    if(_busy)throw const FormatException('P22_METADATA_BATCH_BUSY');
    final binding=_binding(),encoded=intent.encode(),journal=_journal(binding);
    _busy=true;
    try{
      await journal.reserve(P22MetadataCommand.batch,encoded);
      _check(binding);
      final raw=await applyRpc(intent.body);
      _check(binding);
      intent.batch.verifyReceipt(raw,intent.body);
      final current=await projectionReadback();
      _check(binding);
      if(!_same(current.baseHead,raw['head'])||!_same(current.head,raw['projectionHead'])||
          !intent.matchesReadback(current)){
        // Later publications cannot prove the original exact readback.
        throw const FormatException('P22_PROJECTION_READBACK_HOLD');
      }
      await journal.remove(P22MetadataCommand.batch,encoded);
      return current;
    }finally{_busy=false;}
  }

  Future<String> preview(P22MetadataBatch batch) async {
    final binding = _binding();
    final journal = _journal(binding);
    if (await journal.read(P22MetadataCommand.batch) != null ||
        await journal.read(P22MetadataCommand.single) != null) {
      throw const FormatException('P22_METADATA_PENDING');
    }
    _check(binding);
    final raw = await previewRpc(batch.body);
    _check(binding);
    return batch.validatePreview(raw);
  }

  Future<P22BatchCompletion> apply(P22MetadataBatchIntent intent) async {
    if (_busy) throw const FormatException('P22_METADATA_BATCH_BUSY');
    final binding = _binding(), encoded = intent.encode();
    final journal = _journal(binding);
    _busy = true;
    try {
      await journal.reserve(P22MetadataCommand.batch, encoded);
      _check(binding);
      final Map<String, dynamic> raw;
      try {
        raw = await applyRpc(intent.body);
      } on AlchemistFailure catch (failure) {
        if (failure.status == 409 && const {
          'REVISION_CONFLICT', 'CATALOG_REVISION_NOT_CURRENT',
          'METADATA_REVISION_CONFLICT', 'METADATA_PREVIEW_CHANGED',
        }.contains(failure.code)) {
          await journal.remove(P22MetadataCommand.batch, encoded);
        }
        rethrow;
      }
      _check(binding);
      final committed = intent.validateReceipt(raw);
      final current = await client.metadataCatalog();
      _check(binding);
      final at = current.head['catalogRevision'] as int;
      final committedAt = committed['catalogRevision'] as int;
      if (at < committedAt || (at == committedAt &&
          current.head['snapshotId'] != committed['snapshotId'])) {
        throw const FormatException('P22_METADATA_BATCH_READBACK');
      }
      final matches = intent.matchesReadback(current);
      if (at == committedAt && !matches) throw const FormatException('P22_METADATA_BATCH_READBACK');
      await journal.remove(P22MetadataCommand.batch, encoded);
      return (catalog: current, matchesReadback: matches);
    } finally {
      _busy = false;
    }
  }
}

/// Frozen projection editorial request, distinct from legacy metadata edits.
class P22ProjectionMetadataBatch {
  P22ProjectionMetadataBatch(Map<String,dynamic> value)
      : _body=Map<String,dynamic>.from(jsonDecode(canonicalContent(value)) as Map) {
    final b=_body;
    if(!_keys(b,{'schemaVersion','scope','expectedCatalogRevision','expectedSnapshotId',
      'expectedProjectionId','categories','cards','coverBindings'})||
      b['schemaVersion']!=2||b['scope']!=P22MetadataEdit.scope||
      b['expectedCatalogRevision'] is! int||(b['expectedCatalogRevision'] as int)<1||
      !_snapshot(b['expectedSnapshotId'])||
      !(b['expectedProjectionId']==null||_snapshot(b['expectedProjectionId']))){
      throw const FormatException('PROJECTION_METADATA_REQUEST');
    }
    final cats=b['categories'],cards=b['cards'],covers=b['coverBindings'];
    if(cats is! List||cats.length>256||cards is! List||cards.length>4096||
      covers is! List||covers.length>4096)throw const FormatException('PROJECTION_METADATA_REQUEST');
    final ids=<String>{},refs=<String>{};
    for(final x in cats){
      if(x is! Map||!_keys(x,{'id','name','order'})||x['id'] is! String||!_id.hasMatch(x['id'])||
        !ids.add(x['id'] as String)||x['name'] is! String||(x['name'] as String).trim().isEmpty||
        x['order'] is! int)throw const FormatException('PROJECTION_CATEGORY');
    }
    for(final x in cards){
      if(x is! Map||!_keys(x,{'ref','card'})||!_node(x['ref'])||!refs.add(canonicalContent(x['ref'])))
        throw const FormatException('PROJECTION_CARD');
      final card=x['card'];
      final seed=b['expectedProjectionId']==null;
      if(card is! Map||!_keys(card,{'title','annotation','description','categoryIds','coverSha256',
        if(!seed)...{'type','durationMs','durationEstimate','provenance','visibility'}})||
        card['title'] is! String||(card['title'] as String).trim().isEmpty||
        card['annotation'] is! String||card['description'] is! String||
        card['categoryIds'] is! List||!(card['categoryIds'] as List).every(ids.contains)||
        !(card['coverSha256']==null||_validSha(card['coverSha256'])))throw const FormatException('PROJECTION_CARD');
    }
    final bound=<String>{};
    for(final x in covers){
      if(x is! Map||!_keys(x,{'ref','source','operationId','receiptId'})||
        !refs.contains(canonicalContent(x['ref']))||!bound.add(canonicalContent(x['ref']))||
        x['operationId'] is! String||!_id.hasMatch(x['operationId'])||
        x['receiptId'] is! String||!RegExp(r'^package-media:[a-f0-9]{64}$').hasMatch(x['receiptId'])||
        x['source'] is! Map||!_keys(x['source'],{'contentId','revisionId','sha256','byteLength','mime'})||
        !_validSha(x['source']['sha256'])||x['source']['byteLength'] is! int||
        (x['source']['byteLength'] as int)<1||
        !const ['image/png','image/jpeg','image/webp'].contains(x['source']['mime']))
        throw const FormatException('PROJECTION_COVER_PROOF_REQUIRED');
    }
  }
  final Map<String,dynamic> _body;
  Map<String,dynamic> get body=>Map<String,dynamic>.from(jsonDecode(canonicalContent(_body)) as Map);
  static bool _keys(Map x,Set<String> keys)=>x.length==keys.length&&keys.every(x.containsKey);
  static bool _snapshot(Object? x)=>x is String&&RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(x);
  static bool _node(Object? x)=>x is Map&&_keys(x,{'type','logicalId','revisionId','sha256'})&&
    const ['track','module','program','course'].contains(x['type'])&&x['logicalId'] is String&&
    _id.hasMatch(x['logicalId'])&&_validSha(x['revisionId'])&&_validSha(x['sha256']);
  Map<String,dynamic> validatePreview(Map raw){
    final p=raw['preview'];
    if(raw['source']!='authoritative-sql'||!_validSha(raw['previewId'])||p is! Map||
        p['schemaVersion']!=2||p['scope']!=_body['scope']||
        p['baseSnapshotId']!=_body['expectedSnapshotId']||p['projectionId']!=_body['expectedProjectionId']||
        !_same(p['categories'],_body['categories'])||!_same(p['coverBindings'],_body['coverBindings'])||
        p['cards'] is! List||p['coverFiles'] is! List){
      throw const FormatException('PROJECTION_METADATA_PREVIEW');
    }
    final returned={for(final x in p['cards'] as List) canonicalContent(x['ref']):x['card']};
    if(returned.length!=(_body['cards'] as List).length)throw const FormatException('PROJECTION_METADATA_PREVIEW');
    for(final x in _body['cards'] as List){
      final card=returned[canonicalContent(x['ref'])];
      if(card is! Map||(x['card'] as Map).entries.any((e)=>!_same(card[e.key],e.value))){
        throw const FormatException('PROJECTION_METADATA_PREVIEW');
      }
    }
    return Map<String,dynamic>.from(jsonDecode(canonicalContent(raw)) as Map);
  }
  Map<String,dynamic> applyBody(Map preview,String requestId){
    final p=validatePreview(preview);
    if(!_id.hasMatch(requestId))throw const FormatException('PROJECTION_METADATA_REQUEST');
    return {...body,'previewId':p['previewId'],'requestId':requestId};
  }
  void verifyReceipt(Map raw,Map exactRequest){
    final h=raw['head'],p=raw['projectionHead'];
    if(raw['source']!='authoritative-sql'||raw['schemaVersion']!=2||
        raw['requestId']!=exactRequest['requestId']||
        raw['receiptId'] is! String||!RegExp(r'^catalog-metadata-batch:[a-f0-9]{64}$').hasMatch(raw['receiptId'])||
        h is! Map||p is! Map||h['scope']!=_body['scope']||p['scope']!=h['scope']||
        p['schemaVersion']!=2||p['baseSnapshotId']!=h['snapshotId']||
        p['catalogRevision']!=h['catalogRevision']||
        ![ _body['expectedCatalogRevision'],(_body['expectedCatalogRevision'] as int)+1].contains(h['catalogRevision'])||
        !_snapshot(h['snapshotId'])||!_snapshot(p['snapshotId'])||
        !_same(raw['coverBindings'],_body['coverBindings'])){
      throw const FormatException('PROJECTION_METADATA_RECEIPT');
    }
  }
}

/// Immutable v2 command envelope, not a credential or authorization grant.
class P22ProjectionMetadataIntent {
  P22ProjectionMetadataIntent(this.batch,Map preview,String requestId)
      : _preview=batch.validatePreview(preview),_requestId=requestId {
    batch.applyBody(_preview,_requestId);
  }
  final P22ProjectionMetadataBatch batch;
  final Map<String,dynamic> _preview;
  final String _requestId;
  String get requestId=>_requestId;
  Map<String,dynamic> get body=>batch.applyBody(_preview,_requestId);
  String encode()=>canonicalContent({'schemaVersion':2,'body':body,'preview':_preview});
  factory P22ProjectionMetadataIntent.decode(String encoded){
    final r=jsonDecode(encoded);
    if(r is! Map||r.length!=3||r['schemaVersion']!=2||r['body'] is! Map||r['preview'] is! Map){
      throw const FormatException('P22_PROJECTION_METADATA_INTENT');
    }
    final b=Map<String,dynamic>.from(r['body']);
    final requestId=b.remove('requestId'),previewId=b.remove('previewId');
    if(requestId is! String||previewId!=r['preview']['previewId']){
      throw const FormatException('P22_PROJECTION_METADATA_INTENT');
    }
    final intent=P22ProjectionMetadataIntent(P22ProjectionMetadataBatch(b),r['preview'],requestId);
    if(intent.encode()!=encoded)throw const FormatException('P22_PROJECTION_METADATA_INTENT');
    return intent;
  }
  bool matchesReadback(VerifiedCatalogProjection projection){
    final p=projection.snapshot,preview=_preview['preview'] as Map;
    final actual={for(final n in p['nodes'] as List)canonicalContent(n['ref']):n['card']};
    final expected={for(final n in preview['cards'] as List)canonicalContent(n['ref']):n['card']};
    return _same(actual,expected)&&_same(p['categories'],preview['categories'])&&
      _same((p['files'] as List).where((f)=>(f['mime'] as String).startsWith('image/')).toList(),
        preview['coverFiles']);
  }
}
