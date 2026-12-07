import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/foundation.dart' show TargetPlatform, debugDefaultTargetPlatformOverride;
import 'package:flutter/services.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart' show contentDigest;
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/catalog_snapshot_sync.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';
import 'package:sulfi_hypnotherapy/services/session_audio_handler.dart';
import 'package:sulfi_hypnotherapy/services/p22_client_events.dart';
import 'package:sulfi_hypnotherapy/services/p22_v2_transfer.dart';
import 'package:sulfi_hypnotherapy/services/p22_capsule_meta.dart';
import 'package:sulfi_hypnotherapy/services/p22_r1_wire.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/session_engine.dart';
import 'support/task15_fixture.dart';
import 'support/session_transport_fake.dart';

String hash(String c) => List.filled(64, c).join();
Map<String, dynamic> ref(String type, String id, String rev, String digest) =>
    {'type': type, 'logicalId': id, 'revisionId': rev, 'sha256': digest};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('B4 new readiness cannot promote full install without qualified prefix',(){
    expect(unqualifiedOfficialReadiness(authenticated:true,pending:false,fullInstall:true,partialInstall:true),
      OfficialReadiness.blocked);
    expect(unqualifiedOfficialReadiness(authenticated:true,pending:true,fullInstall:true,partialInstall:false),
      OfficialReadiness.waitSync);
    expect(unqualifiedOfficialReadiness(authenticated:false,pending:false,fullInstall:true,partialInstall:false),
      OfficialReadiness.waitAuth);
  });
  test('B4 completion read accepts exact prefix, never HOLD as a next step',(){
    final entry={'contentId':'course','revisionId':hash('a'),'course':{
      'schemaVersion':2,'programs':[{'programId':'a','stepId':'s1'},{'programId':'b','stepId':'s2'}]}};
    final raw={'source':'authoritative-sql','schemaVersion':1,'courseId':'course',
      'courseRevisionId':hash('a'),'completedProgramIds':['a'],'completedCount':1,'totalCount':2,
      'firstUncompletedStepId':'s2','state':'CURRENT'};
    expect(OfficialCourseProgress(raw,entry).firstUncompletedStepId,'s2');
    expect(()=>OfficialCourseProgress({...raw,'state':'HOLD'},entry),throwsFormatException);
    expect(()=>OfficialCourseProgress({...raw,'completedProgramIds':['b'],'firstUncompletedStepId':'s1'},entry),throwsFormatException);
  });
  test('B4 duration and unknown local bytes are truthful',(){
    expect(projectionBytesLabel(null),'неизвестно');
    expect(projectionBytesLabel(0),'0 Б');
    expect(projectionDurationLabel(null,false),'Длительность неизвестна');
    expect(projectionDurationLabel(60000,true),'≈ 1 мин 0 с');
  });
  test('B4 versioned cascade preview keeps exact existing ordinary wire',(){
    final w=P22R1Wire.resolve('content/v2/cascade-preview',{'scope':'client:public'});
    expect(w.path,'/_iam/r1/p22/content/v2/cascade-preview');
    expect(w.action,isNull);
  });
  test('CB V3 child wire is ordinary and never aliases a full parent install',(){
    final request=<String,dynamic>{'scope':'client:public','requestId':'child-1',
      'snapshotId':'sha256-'+hash('a'),'projectionId':'sha256-'+hash('b'),
      'parentPin':{'contentId':'p','revisionId':hash('c'),'sha256':hash('d'),'closureHash':hash('e')},
      'node':ref('track','a',hash('f'),hash('f')),'subgraphHash':hash('1'),'present':[]};
    final wire=P22R1Wire.resolve('content/v2/child-admit',request);
    expect(wire.path,'/_iam/r1/p22/content/v2/child-admit');
    expect(wire.action,isNull);
    expect(()=>P22VerifiedChildPlan({'capability':p22FilesCapability,'meta':{}},request:request),throwsFormatException);
    expect(P22V2Transfer.childEvidenceKey('a',request),isNot(P22V2Transfer.installedKey('a',request['parentPin'] as Map)));
    expect(P22V2Transfer.childEvidenceKey('a',request),isNot(P22V2Transfer.childEvidenceKey('b',request)));
  });
  sqfliteFfiInit();

  final root = ref('program', 'p', 'rp', hash('f'));
  final a = ref('track', 'a', 'ra', hash('1'));
  final b = ref('track', 'b', 'rb', hash('2'));
  final audio = {'sha256': hash('a'), 'byteLength': 7, 'mime': 'audio/mpeg'};
  final cover = {'sha256': hash('c'), 'byteLength': 50, 'mime': 'image/png'};
  const expected = '1c93cf31c2cf460e9cffc0350190f0395cc537a799c54fbc5eb7c0473fdd9f40';
  Map<String, dynamic> node(Map r, List dependencies, String? file,
      {String? coverSha, String? subgraphHash}) => {
    'ref': r, 'dependencies': dependencies, 'fileSha256': file,
    'subgraphHash': subgraphHash ?? hash('0'),
    'card': {'coverSha256': coverSha},
  };
  List<Map<String, dynamic>> graph() => [
    node(b, [], audio['sha256'] as String),
    node(root, [b, a], null, coverSha: cover['sha256'] as String,
        subgraphHash: expected),
    node(a, [], audio['sha256'] as String),
  ];

  test('CA A1 cross-language vector: cover not audio and edge order kept', () {
    final nodes = graph();
    final result = verifyCatalogProjectionAudioClosure(root, nodes, [audio, cover], expected);
    expect(result['requiredBytes'], 7);
    expect(result['files'], [audio]);
    expect(result['subgraphHash'], expected);
    final alternate = {...cover, 'sha256': hash('d'), 'byteLength': 90};
    nodes[1]['card']['coverSha256'] = alternate['sha256'];
    expect(catalogProjectionAudioClosure(root, nodes, [audio, alternate])['subgraphHash'], expected);
    nodes[1]['dependencies'] = [a, b];
    expect(catalogProjectionAudioClosure(root, nodes, [audio, alternate])['subgraphHash'], isNot(expected));
    expect(() => verifyCatalogProjectionAudioClosure(root, nodes, [audio, alternate], expected),
        throwsA(isA<FormatException>()));
  });

  test('CA A1 exact dependency, cycle and descriptor conflicts fail closed', () {
    final nodes = graph();
    nodes[1]['dependencies'] = [{...a, 'sha256': hash('3')}];
    expect(() => catalogProjectionAudioClosure(root, nodes, [audio, cover]),
        throwsA(isA<FormatException>()));
    nodes[1]['dependencies'] = [root];
    expect(() => catalogProjectionAudioClosure(root, nodes, [audio, cover]),
        throwsA(isA<FormatException>()));
    expect(() => catalogProjectionAudioClosure(root, graph(), [audio, {...audio, 'byteLength': 8}, cover]),
        throwsA(isA<FormatException>()));
    final wrong = graph();
    wrong[0]['fileSha256'] = cover['sha256'];
    expect(() => catalogProjectionAudioClosure(root, wrong, [audio, cover]),
        throwsA(isA<FormatException>()));
  });

  test('CA B3 known owner bytes vs unknown and descriptor conflict', () {
    expect(catalogProjectionBytes([audio]),
        {'requiredBytes': 7, 'localBytes': null, 'missingBytes': null});
    expect(catalogProjectionBytes([audio], verifiedOwnerFiles: []),
        {'requiredBytes': 7, 'localBytes': 0, 'missingBytes': 7});
    expect(catalogProjectionBytes([audio], verifiedOwnerFiles: [audio, cover]),
        {'requiredBytes': 7, 'localBytes': 7, 'missingBytes': 0});
    expect(() => catalogProjectionBytes([audio], verifiedOwnerFiles: [{...audio, 'mime': 'audio/wav'}]),
        throwsA(isA<FormatException>()));
  });


  test('CA A1 exact base binding and five-field root descriptor', () {
    final model=ref('program','p',hash('f'),hash('f'));
    final old=<String,dynamic>{'contentId':'capsule','revisionId':hash('f'),
      'sha256':hash('e'),'dependencies':[],
      'capsuleV2':{'closureHash':hash('d'),'roots':[
        {'type':'template','logicalId':'p','revision':hash('f'),'digest':hash('f')},
      ]}};
    final base=<String,dynamic>{'schemaVersion':1,'scope':'client:public','catalogRevision':2,'items':[old]};
    final baseHash=contentDigest(base);
    final baseHead={'schemaVersion':1,'scope':'client:public','catalogRevision':2,
      'snapshotHash':baseHash,'snapshotId':'sha256-'+baseHash};
    final snapshot=<String,dynamic>{
      'schemaVersion':2,'scope':'client:public','catalogRevision':2,
      'createdAt':'2026-12-06T10:00:00Z','baseSnapshotId':baseHead['snapshotId'],
      'items':[{'contentId':old['contentId'],'revisionId':old['revisionId'],'sha256':old['sha256'],
        'packageClosureHash':hash('d'),'node':model}],
      'nodes':[{
        ...node(model,[],null),
        'card':{'title':'P','annotation':'','description':'','durationMs':1000,
          'durationEstimate':false,'coverSha256':null,'type':'program','categoryIds':[],
          'provenance':'fixture','visibility':'fixture'},
      }], 'files':[],'categories':[],'vitrineConfig':null,'configRevision':null,
    };
    Map<String,dynamic> headFor(Map x){
      final h=contentDigest(x);
      return {'schemaVersion':2,'scope':x['scope'],'catalogRevision':x['catalogRevision'],
        'createdAt':x['createdAt'],'baseSnapshotId':x['baseSnapshotId'],
        'snapshotId':'sha256-'+h,'snapshotHash':h};
    }
    expect(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(snapshot),snapshot),returnsNormally);
    final wrong={...snapshot,'baseSnapshotId':'sha256-'+hash('b')};
    expect(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(wrong),wrong),throwsA(isA<FormatException>()));
    final missing={...snapshot,'items':[]};
    expect(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(missing),missing),throwsA(isA<FormatException>()));
    final extra={...snapshot,'items':[{
      ...((snapshot['items'] as List).single as Map),'legacy':true,
    }]};
    expect(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(extra),extra),throwsA(isA<FormatException>()));
  });

  test('CA B3 logical bytes vs unique bytes and no cover-as-audio', () {
    expect(catalogProjectionAudioUnion([[audio],[audio]]),
        {'files':[audio],'requiredBytes':7,'logicalBytes':14});
    expect(()=>catalogProjectionAudioUnion([[audio],[{...audio,'byteLength':8}]]),throwsA(isA<FormatException>()));
    expect(()=>catalogProjectionAudioUnion([[cover]]),throwsA(isA<FormatException>()));
  });

  group('CA A4 local plan', () {
    late Database db;
    late String owner;
    late Course22PlanStore store;
    String legacyKey() => 'course22_plan:${digest22(owner)}';
    String v2Key() => 'course22_plan_v2:${digest22(owner)}';
    Future<void> put(String key, Object? value) async {
      await db.insert('app_settings', {'name': key, 'value': jsonEncode(value)},
          conflictAlgorithm: ConflictAlgorithm.replace);
    }
    Future<Object?> read(String key) async {
      final rows = await db.query('app_settings', where: 'name=?', whereArgs: [key]);
      return rows.isEmpty ? null : jsonDecode(rows.single['value'] as String);
    }
    Future<void> draft(String id) => put(
        '${Course22PlanStore.personalPrefix(owner)}$id',
        {'contentId': id, 'origin': 'personal', 'programRefs': [{'contentId': 'program'}]});
    setUp(() async {
      db = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath);
      await db.execute('CREATE TABLE app_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
      owner = 'account-a';
      store = Course22PlanStore(db, owner: () => owner);
    });
    tearDown(() => db.close());

    test('verified personal migration, legacy mirror, unambiguous downgrade, owner isolation', () async {
      await draft('x'); await draft('y');
      await put(legacyKey(), ['x']);
      expect(await store.load(), ['x']);
      expect(await read(v2Key()), [{'kind': 'personal', 'courseId': 'x'}]);
      await put(legacyKey(), ['y','x']); // old client change, personal-only
      expect(await store.load(), ['y','x']);
      await store.remove('x');
      expect(await read(legacyKey()), ['y']);
      expect(await read('${Course22PlanStore.personalPrefix(owner)}x'), isNotNull);
      owner = 'account-b';
      expect(await store.load(), isEmpty);
      owner = 'account-a';
      expect(await store.load(), ['y']);
    });

    test('official reference never enters legacy mirror and cannot be removed by personal UI', () async {
      await draft('x'); await draft('y');
      await put(legacyKey(), ['x','y']);
      await store.load();
      // Fixture reference only: no official admission/start or public insertion API.
      await put(v2Key(), [
        {'kind':'personal','courseId':'x'},
        {'kind':'official','courseId':'x'},
        {'kind':'personal','courseId':'y'},
      ]);
      await store.reorder(['x','y'], ['y','x']);
      expect(await read(legacyKey()), ['y','x']);
      await store.remove('x');
      expect(await read(v2Key()), [
        {'kind':'personal','courseId':'y'},
        {'kind':'official','courseId':'x'},
      ]);
      expect(await read(legacyKey()), ['y']);
      await put(legacyKey(), ['x']); // old-client placement ambiguous
      final before = await read(v2Key());
      await expectLater(store.loadEntries(), throwsA(isA<FormatException>()));
      expect(await read(v2Key()), before);
      expect(await read(legacyKey()), ['x']);
    });

    test('unverified legacy personal ID does not migrate or disappear', () async {
      await put(legacyKey(), ['foreign']);
      await expectLater(store.loadEntries(), throwsA(isA<FormatException>()));
      expect(await read(v2Key()), isNull);
      expect(await read(legacyKey()), ['foreign']);
    });
  });

  test('CA A2 local natural run matches exact durable execution only', () {
    final time = DateTime.utc(2026, 12, 6);
    final snapshot = CurrentSessionDraft(
      plan: SessionPlan(steps: const [
        SessionStep(id:'step', kind:StepKind.audio, title:'Track', audioAssetId:'audio', durationMs:1000),
      ]), updatedAt: time, baseTemplateId:'p', baseTemplateVersion:1,
    );
    SessionRun run({String id='run', RunStatus status=RunStatus.completed,
        List<String> skipped=const [], List<String> completed=const ['step']}) => SessionRun(
          id:id, displayNumber:1, name:'Fixture', snapshot:snapshot,
          startedAt:time, endedAt:time.add(const Duration(seconds:1)),
          status:status, skippedStepIds:skipped, completedStepIds:completed);
    expect(matchesDurableNaturalCompletion22(run(),run()), isTrue);
    expect(matchesDurableNaturalCompletion22(run(id:'other'),run()), isFalse);
    expect(matchesDurableNaturalCompletion22(run(status:RunStatus.running),run()), isFalse);
    expect(matchesDurableNaturalCompletion22(run(skipped:['step']),run()), isFalse);
    expect(matchesDurableNaturalCompletion22(run(completed:[]),run()), isFalse);
    final context = <String,dynamic>{
      'courseId':'c','courseRevisionId':hash('d'),'stepId':'step','programId':'p',
      'programPin':{'contentId':'capsule','revisionId':hash('e'),'sha256':hash('a'),'closureHash':hash('b')},
      'runId':'run','installReceiptId':'v2-install:'+hash('c'),
    };
    expect(completionContextDigest22(context), digest22(context));
    expect(completionContextDigest22({...context,'runId':'other'}), isNot(completionContextDigest22(context)));
    expect(() => completionContextDigest22({...context,'uid':'foreign'}), throwsA(isA<FormatException>()));
  });

  test('CB V2 installation evidence separates owners, course revisions and steps', () {
    final step = <String,dynamic>{
      'courseId':'course','courseRevisionId':hash('c'),'stepId':'first',
      'pin':{'contentId':'capsule','revisionId':hash('a'),'sha256':hash('b'),'closureHash':hash('d')},
    };
    final key = P22V2Transfer.courseEvidenceKey('account',step);
    expect(P22V2Transfer.courseEvidenceKey('other',step),isNot(key));
    for (final change in [
      {'courseId':'other-course'},{'courseRevisionId':hash('e')},{'stepId':'second'},
    ]) {
      expect(P22V2Transfer.courseEvidenceKey('account',{...step,...change}),isNot(key));
    }
  });

  test('CA C1a first vote label, strict v1 unchanged, no unqualified details', () {
    final rating = <String,dynamic>{
      'schemaVersion':2,'scope':'client:public','programId':'p',
      'ratingEpochId':'epoch','ratingRevision':2,'state':'VISIBLE',
      'count':1,'scoreSum':5,'detailState':'SUPPRESSED','distribution':null,'cohorts':null,
    };
    final verified = ProgramOverallRatingV2.verify(rating,digest22(rating),
        expectedProgramId:'p', expectedEpoch:'epoch');
    expect(publicOverallLabelV2(verified),'5,0 · N=1 · предварительно');
    expect(publicOverallLabelV2(null),'Нет данных');
    expect(publicOverallLabel22({'n':1,'mean':5}),'Недостаточно оценок');
    expect(() => ProgramOverallRatingV2.verify(rating,digest22(rating),
        expectedProgramId:'other', expectedEpoch:'epoch'), throwsA(isA<FormatException>()));
    final unsafe = {...rating,'distribution':[0,0,0,0,1]};
    expect(() => ProgramOverallRatingV2.verify(unsafe,digest22(unsafe),
        expectedProgramId:'p', expectedEpoch:'epoch'), throwsA(isA<FormatException>()));
  });

  test('CA C3 late audio event cannot target a replacement or stopped run', () {
    expect(audioRunEventMatches22('run','run',active:true),isTrue);
    expect(audioRunEventMatches22('old','new',active:true),isFalse);
    expect(audioRunEventMatches22('run','run',active:false),isFalse);
    expect(audioRunEventMatches22(null,null,active:true),isFalse);
  });

  group('CA C1a §26.3 version-specific cache', () {
    late Database db;
    late P22ClientEvents events;
    late P22RatingPin pin;
    late P22EventBinding binding;
    late String owner;
    late int generation;
    late bool exactCurrentPin, roleRead, serverDenied;
    late int revision, count, sum;
    late String epoch;
    late List<Map<String,dynamic>> requests;
    late P22RatingCache cache;

    Map<String,dynamic> envelope(int version, {int? rev, int? n, int? score,
        String? epochId, String? program}) {
      final votes=n??count, total=score??sum;
      final visible=votes>0&&(version==2||votes>=5);
      final rating=<String,dynamic>{
        'schemaVersion':version,'scope':'client:public',
        'programId':program??pin.programId,'ratingEpochId':epochId??epoch,
        'ratingRevision':rev??revision,
        'state':votes==0?'NO_RATINGS':visible?'VISIBLE':'INSUFFICIENT',
        if(visible) ...{'count':votes,'scoreSum':total},
        if(version==2) ...{'detailState':'SUPPRESSED','distribution':null,'cohorts':null},
      };
      return {'source':'authoritative-sql','rating':rating,'ratingHash':contentDigest(rating)};
    }

    bool currentPin(P22RatingPin candidate) =>
        exactCurrentPin && candidate.programId==pin.programId &&
        contentDigest(candidate.pin)==contentDigest(pin.pin);

    setUp(() async {
      db=await databaseFactoryFfi.openDatabase(inMemoryDatabasePath);
      await db.execute('CREATE TABLE app_settings (name TEXT PRIMARY KEY,value TEXT NOT NULL)');
      owner='account-a'; generation=1; exactCurrentPin=true; roleRead=true;
      serverDenied=false; revision=2; count=1; sum=5; epoch='epoch-1';
      requests=[];
      pin=P22RatingPin('program',{'contentId':'capsule','revisionId':hash('a'),
        'sha256':hash('b'),'closureHash':hash('c')});
      events=P22ClientEvents(db,deployment:'fixture',owner:()=>owner,
        generation:()=>generation,canCapture:()=>true,canDeliver:()=>true);
      binding=events.binding()!;
      cache=P22RatingCache(events,canRead:(_)=>roleRead,canReadV2:currentPin,
        rpc:(path,body) async {
          expect(path,'ratings/v1/read');
          requests.add(body);
          if(serverDenied)throw AlchemistFailure.server(403,'IAM_CONTENT_SECURITY_DENIED');
          return envelope(body['acceptSchemaVersion']==2?2:1);
        });
    });
    tearDown(()=>db.close());

    P22RatingViewBinding freshView({
      Future<bool> Function()? readHead,
      bool Function()? active,
    }) => P22RatingViewBinding(
      binding: binding,
      head: {'schemaVersion':1,'scope':'client:public',
        'snapshotId':'sha256-'+hash('b'),'snapshotHash':hash('b')},
      pins: [pin], currentIdentity: () => events.current(binding) &&
          roleRead && (active?.call() ?? true),
      readCurrentHead: readHead ?? (() async => true),
    );

    test('S1 fresh view separates request preguard from disclosure; no cache authority', () async {
      var heads = 0;
      final view = freshView(readHead: () async {heads++; return true;});
      final fresh = P22RatingCache(events,canRead:(_)=>roleRead,rpc:cache.rpc);
      expect(view.labelFor(pin),isNull);
      final first = await fresh.refreshForCurrentView(view,pin);
      expect(first!.schemaVersion,2);
      expect(heads,2);
      expect(requests.single,{...pin.readBody,'acceptSchemaVersion':2});
      expect(view.labelFor(pin),'5,0 · N=1 · предварительно');
      expect(await fresh.cached(binding,pin,schemaVersion:2),isNull);
      final other = freshView();
      expect(other.labelFor(pin),isNull);
      view.close();
      expect(view.labelFor(pin),isNull);
      other.close();
    });

    test('S1 HEAD change after response prevents any disclosure', () async {
      var heads = 0;
      final view = freshView(readHead: () async => ++heads == 1);
      final fresh = P22RatingCache(events,canRead:(_)=>true,rpc:cache.rpc);
      expect(await fresh.refreshForCurrentView(view,pin),isNull);
      expect(requests.length,1);
      expect(view.isCurrent,isFalse);
      expect(view.labelFor(pin),isNull);
      expect(await fresh.cached(binding,pin,schemaVersion:2),isNull);
    });

    test('S1 denial, wrong pin, identity change and failed refresh fail closed', () async {
      final view = freshView();
      final fresh = P22RatingCache(events,canRead:(_)=>roleRead,rpc:cache.rpc);
      final wrong = P22RatingPin(pin.programId,{...pin.pin,'sha256':hash('f')});
      await expectLater(fresh.refreshForCurrentView(view,wrong),throwsFormatException);
      expect(requests,isEmpty);
      await fresh.refreshForCurrentView(view,pin);
      serverDenied=true;
      await expectLater(fresh.refreshForCurrentView(view,pin),throwsA(isA<AlchemistFailure>()));
      expect(view.labelFor(pin),isNull);
      serverDenied=false;
      revision++;
      await fresh.refreshForCurrentView(view,pin);
      generation++;
      expect(view.labelFor(pin),isNull);
      view.close();
    });

    test('S1 close and superseded ticket cannot resurrect delayed response', () async {
      final view = freshView();
      final started=Completer<void>(), pending=Completer<Map<String,dynamic>>();
      final fresh=P22RatingCache(events,canRead:(_)=>true,
        rpc:(_,_) {started.complete();return pending.future;});
      final lateResult=fresh.refreshForCurrentView(view,pin);
      final expectation=expectLater(lateResult,throwsFormatException);
      await started.future;
      await fresh.invalidate(binding,pin);
      view.close();
      pending.complete(envelope(2));
      await expectation;
      expect(view.labelFor(pin),isNull);
    });

    test('same route, v1 default, first vote v2, separate hashes and shared revision fence', () async {
      final old=await cache.refresh(binding,pin);
      expect(requests.single,pin.readBody);
      expect(old!.schemaVersion,1);
      expect(old.label,'Недостаточно оценок');
      final first=await cache.refresh(binding,pin,schemaVersion:2);
      expect(requests.last,{...pin.readBody,'acceptSchemaVersion':2});
      expect(first!.schemaVersion,2);
      expect(first.label,'5,0 · N=1 · предварительно');
      expect(first.revision,old.revision);
      expect(first.hash,isNot(old.hash));
      expect((await cache.cached(binding,pin))!.hash,old.hash);
      expect((await cache.cached(binding,pin,schemaVersion:2))!.hash,first.hash);
      count=4;sum=17;revision=5;
      final fourth=await cache.refresh(binding,pin,schemaVersion:2);
      expect(fourth!.revision,5);
      expect(await cache.cached(binding,pin),isNull);
      expect((await cache.refresh(binding,pin))!.label,'Недостаточно оценок');
      expect((await cache.refresh(binding,pin,schemaVersion:2))!.hash,fourth.hash);
      sum=16;
      await expectLater(cache.refresh(binding,pin,schemaVersion:2),throwsFormatException);
      revision=4;
      await expectLater(cache.refresh(binding,pin),throwsFormatException);
      await expectLater(cache.refresh(binding,pin,schemaVersion:3),throwsFormatException);
    });

    test('unknown or wrong pin/epoch/version never becomes a v2 cache entry', () async {
      final first=envelope(2);
      expect(()=>P22RatingOverlay(pin,first),throwsFormatException);
      expect(()=>P22RatingOverlay(pin,envelope(1),schemaVersion:2),throwsFormatException);
      expect(()=>P22RatingOverlay(pin,envelope(2,program:'other'),schemaVersion:2),throwsFormatException);
      expect(()=>P22RatingOverlay(pin,first,schemaVersion:2,expectedEpoch:'other'),throwsFormatException);
      final gated=P22RatingCache(events,canRead:(_)=>true,
        rpc:(_,_) async=>throw StateError('must not dispatch without exact current pin gate'));
      expect(await gated.cached(binding,pin,schemaVersion:2),isNull);
      await expectLater(gated.refresh(binding,pin,schemaVersion:2),throwsFormatException);
      final wrong=P22RatingPin(pin.programId,{...pin.pin,'sha256':hash('f')});
      await expectLater(cache.refresh(binding,wrong,schemaVersion:2),throwsFormatException);
      expect(requests,isEmpty);
      await cache.refresh(binding,pin,schemaVersion:2);
      epoch='epoch-other';
      await expectLater(cache.refresh(binding,pin,schemaVersion:2),throwsFormatException);
      epoch='epoch-1';
      exactCurrentPin=false;
      expect(await cache.cached(binding,pin,schemaVersion:2),isNull);
      await expectLater(cache.refresh(binding,pin,schemaVersion:2),throwsFormatException);
      exactCurrentPin=true;
      generation++;
      expect(await cache.cached(binding,pin,schemaVersion:2),isNull);
      owner='account-b';
      expect(await cache.cached(events.binding()!,pin,schemaVersion:2),isNull);
    });

    test('cross-version denial and delayed ticket cannot resurrect old cached data', () async {
      await cache.refresh(binding,pin);
      await cache.refresh(binding,pin,schemaVersion:2);
      final started=Completer<void>(), pending=Completer<Map<String,dynamic>>();
      final delayed=P22RatingCache(events,canRead:(_)=>true,canReadV2:currentPin,
        rpc:(_,_) {started.complete();return pending.future;});
      final lateResult=delayed.refresh(binding,pin,schemaVersion:2);
      await started.future;
      serverDenied=true;
      await expectLater(cache.refresh(binding,pin),throwsA(isA<AlchemistFailure>()));
      pending.complete(envelope(2));
      expect(await lateResult,isNull);
      expect(await cache.cached(binding,pin),isNull);
      expect(await cache.cached(binding,pin,schemaVersion:2),isNull);
      serverDenied=false;
      revision=3;epoch='epoch-2';count=0;sum=0;
      expect((await cache.refresh(binding,pin,schemaVersion:2))!.label,'Нет оценок');
      expect(await cache.cached(binding,pin),isNull);
      await cache.invalidate(binding,pin);
      expect(await cache.cached(binding,pin,schemaVersion:2),isNull);
    });
  });

  group('CA C3 §26.7 session-owned DND source lifecycle', () {
    const channel = MethodChannel('ru.sulfi/session_protection');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    late List<MethodCall> calls;
    late bool permission, pendingRestore;
    late String? nativeRun;
    late Fixture15 fixture;
    late SessionEngine engine;
    late TestTransport transport;

    setUp(() async {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      calls = [];
      permission = true;
      pendingRestore = false;
      nativeRun = null;
      messenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call);
        final args = Map<String, dynamic>.from(call.arguments as Map);
        final id = args['runId'] as String;
        expect(args.keys.toSet(), call.method == 'sessionProtection.begin'
            ? {'runId', 'enabled'} : {'runId'});
        String state;
        switch (call.method) {
          case 'sessionProtection.status':
            state = nativeRun != null && nativeRun != id ? 'RESTORE_PENDING'
                : !permission ? 'NO_PERMISSION'
                : nativeRun == id ? 'ACTIVE' : 'NO_CHANGE';
          case 'sessionProtection.settings':
            state = 'NO_CHANGE';
          case 'sessionProtection.begin':
            expect(args['enabled'], isTrue);
            state = nativeRun != null && nativeRun != id ? 'RESTORE_PENDING'
                : !permission ? 'NO_PERMISSION' : 'ACTIVE';
            if (state == 'ACTIVE') nativeRun = id;
          case 'sessionProtection.end':
            state = nativeRun == null ? 'NO_CHANGE'
                : nativeRun != id || pendingRestore || !permission
                    ? 'RESTORE_PENDING' : 'RESTORED';
            if (state == 'RESTORED') nativeRun = null;
          default:
            throw StateError('Unexpected DND channel method');
        }
        return {'runId': id, 'state': state};
      });
      fixture = await Fixture15.open();
      transport = TestTransport();
      engine = SessionEngine(controller:fixture.c, transport:transport,
          nowMs:()=>0, sessionProtection:SessionOwnRule22(channel:channel));
      final phase = await fixture.c.createPhase('work');
      await fixture.c.addLoose(phase, const SessionStep(
          id:'dnd-work',kind:StepKind.silence,title:'Work',durationMs:null));
    });

    tearDown(() async {
      await engine.close();
      await fixture.close();
      messenger.setMockMethodCallHandler(channel, null);
      debugDefaultTargetPlatformOverride = null;
    });

    test('explicit opt-in only, pause and resume never re-enable, terminal end exact run', () async {
      await engine.start();
      final id = engine.run!.id;
      expect(calls.where((c)=>c.method=='sessionProtection.begin'),isEmpty);
      expect(await engine.enableSessionProtection(),'ACTIVE');
      expect(nativeRun,id);
      await engine.pause();
      expect(nativeRun,id);
      await engine.resume();
      expect(calls.where((c)=>c.method=='sessionProtection.begin'),hasLength(1));
      await engine.interrupt();
      expect(engine.active,isFalse);
      expect(nativeRun,isNull);
      final end=calls.where((c)=>c.method=='sessionProtection.end').single;
      expect(end.arguments,{'runId':id});
      expect(engine.sessionProtectionState,'RESTORED');
    });

    test('permission denial and settings do not interrupt or automatically enable a session', () async {
      await engine.start();
      permission=false;
      expect(await engine.inspectSessionProtection(),'NO_PERMISSION');
      expect(await engine.enableSessionProtection(),'NO_PERMISSION');
      expect(engine.active,isTrue);
      expect(nativeRun,isNull);
      await engine.openSessionProtectionSettings();
      permission=true;
      expect(calls.where((c)=>c.method=='sessionProtection.begin'),hasLength(1));
      expect(await engine.inspectSessionProtection(),'NO_CHANGE');
      expect(nativeRun,isNull);
    });

    test('failed restoration never permits a new rule over the unresolved old run', () async {
      await engine.start();
      final old=engine.run!.id;
      expect(await engine.enableSessionProtection(),'ACTIVE');
      pendingRestore=true;
      await engine.interrupt();
      expect(engine.sessionProtectionState,'RESTORE_PENDING');
      expect(nativeRun,old);
      await engine.start();
      expect(engine.run!.id,isNot(old));
      expect(await engine.enableSessionProtection(),'RESTORE_PENDING');
      expect(engine.active,isTrue);
      expect(calls.where((c)=>c.method=='sessionProtection.begin'),hasLength(1));
      expect(nativeRun,old);
      pendingRestore=false;
      expect(await engine.disableSessionProtection(),'RESTORED');
      expect(nativeRun,isNull);
    });

    test('ordinary natural completion requests restoration, no automatic playback restart', () async {
      await engine.start();
      final id=engine.run!.id;
      await engine.enableSessionProtection();
      await engine.finishWork();
      expect(engine.run!.status,RunStatus.completed);
      expect(nativeRun,isNull);
      expect(calls.where((c)=>c.method=='sessionProtection.end').single.arguments,{'runId':id});
      expect(calls.where((c)=>c.method=='sessionProtection.begin'),hasLength(1));
    });

    test('bridge fails closed for mismatched response and unsupported platform', () async {
      final bridge=SessionOwnRule22(channel:channel);
      messenger.setMockMethodCallHandler(channel, (_) async =>
        {'runId':'other','state':'ACTIVE'});
      expect(await bridge.begin('run'),'RESTORE_PENDING');
      expect(await bridge.end('run'),'RESTORE_PENDING');
      debugDefaultTargetPlatformOverride=TargetPlatform.iOS;
      expect(await bridge.begin('run'),'UNSUPPORTED');
    });
  });
}
