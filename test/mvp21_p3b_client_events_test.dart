import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/feedback22_store.dart';
import 'package:sulfi_hypnotherapy/services/p22_client_events.dart';
import 'package:sulfi_hypnotherapy/services/p22_v2_transfer.dart';
import 'package:sulfi_hypnotherapy/services/playback22_evidence.dart';
import 'package:sulfi_hypnotherapy/ui/booking.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

String hash(String c) => List.filled(64,c).join();

class EventsFixture {
  EventsFixture(this.f);
  final Fixture15 f;
  String? owner = 'account-a';
  int generation = 1;
  bool capture = true, deliver = true, read = true;
  final wakes = <bool>[];
  DateTime now = DateTime.utc(2026,12,2,12);
  P22ClientEvents make({String deployment = 'fixture'}) => P22ClientEvents(f.db,
    deployment:deployment,owner:() => owner,generation:() => generation,
    canCapture:() => capture,canDeliver:() => deliver,
    clock:() => now,wake:(urgent) async {wakes.add(urgent);});
  void switchAccount(String? next) {owner=next;generation++;}
}

P22RatingPin pin({String slot='slot-a',String program='program-a'}) =>
    P22RatingPin(program,{'contentId':slot,'revisionId':hash('a'),
      'sha256':hash('b'),'closureHash':hash('c')});

Map<String,dynamic> overlay(P22RatingPin p, int revision, String epoch,
    {String state='VISIBLE',int count=5,int sum=16}) {
  final rating = {'schemaVersion':1,'scope':'client:public','programId':p.programId,
    'ratingEpochId':epoch,'ratingRevision':revision,'state':state,
    if (state=='VISIBLE') ...{'count':count,'scoreSum':sum}};
  return {'source':'authoritative-sql','rating':rating,'ratingHash':contentDigest(rating)};
}
Map<String,dynamic> receipt(P22ClientEvent e) => {
  'source':'authoritative-sql','receiptId':'${e.kind}:${hash('d')}',
  'eventId':e.eventId,'receivedAt':1796212800000,
};

Future<SessionRun> start(EventsFixture fixture,P22RatingPin p) =>
    fixture.f.c.repository.startRun(CurrentSessionDraft(
      plan:fixture.f.c.draft.plan,updatedAt:fixture.now,
      baseTemplateId:p.programId,baseFingerprint:fixture.f.c.draft.plan.fingerprint));

Future<SessionRun> finish(EventsFixture fixture,SessionRun run) async {
  final done=run.checkpoint(status:RunStatus.completed,
    endedAt:run.startedAt.add(const Duration(seconds:1)));
  await fixture.f.c.repository.checkpoint(done,event:'completed');
  return done;
}

Future<void> install(EventsFixture f,P22RatingPin p) => f.f.db.insert('app_settings',{
  'name':P22V2Transfer.installedKey(f.owner!,p.pin),
  'value':jsonEncode({'pin':p.pin,'root':{'type':'template','logicalId':p.programId,
    'revision':p.pin['revisionId'],'digest':p.pin['revisionId']},'receipt':{
      'source':'authoritative-sql','status':'INSTALLED','pin':p.pin,
      'receiptId':'v2-install:${hash('e')}','localEvidence':'client-reported-atomic-commit',
    },'courseSteps':[]}),
}).then((_){});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('exact rating overlay hides N1-4 and rejects forged or extra fields', () {
    final p=pin();
    expect(P22RatingOverlay(p,overlay(p,1,'initial',state:'NO_RATINGS')).label,'Нет оценок');
    expect(P22RatingOverlay(p,overlay(p,2,'initial',state:'INSUFFICIENT')).label,'Недостаточно оценок');
    for(var n=1;n<5;n++) {
      expect(()=>P22RatingOverlay(p,overlay(p,2,'initial',count:n,sum:n)),throwsFormatException);
    }
    expect(P22RatingOverlay(p,overlay(p,3,'initial')).label,'3,2 · N=5');
    final bad=overlay(p,3,'initial')..['ratingHash']=hash('f');
    expect(()=>P22RatingOverlay(p,bad),throwsFormatException);
    final extra=overlay(p,3,'initial',state:'INSUFFICIENT');
    (extra['rating'] as Map)['count']=3;
    extra['ratingHash']=contentDigest(extra['rating']);
    expect(()=>P22RatingOverlay(p,extra),throwsFormatException);
  });

  test('scoped overlay monotonicity survives restart and delayed response; denial hides cached data', () async {
    final f=await Fixture15.open(client:true);
    addTearDown(f.close);
    final fixture=EventsFixture(f), p=pin();
    final events=fixture.make(), b=events.binding()!;
    var response=overlay(p,2,'initial');
    var denied=false;
    P22RatingCache make(P22ClientEvents e)=>P22RatingCache(e,canRead:(_)=>fixture.read,
      rpc:(path,body) async {
        expect(path,'ratings/v1/read');expect(body,p.readBody);
        if(denied) throw AlchemistFailure.server(403,'SESSION_REVOKED');
        return response;
      });
    var cache=make(events);
    expect((await cache.refresh(b,p))!.revision,2);
    cache=make(fixture.make());
    response=overlay(p,1,'initial');
    await expectLater(cache.refresh(b,p),throwsFormatException);
    expect((await cache.cached(b,p))!.revision,2);
    response=overlay(p,2,'initial',sum:17);
    await expectLater(cache.refresh(b,p),throwsFormatException);
    final started=Completer<void>(), wait=Completer<Map<String,dynamic>>();
    final old=P22RatingCache(events,canRead:(_)=>true,rpc:(_,_) {
      started.complete();return wait.future;
    });
    final delayed=old.refresh(b,p);
    await started.future;
    response=overlay(p,3,'epoch-new',state:'NO_RATINGS');
    expect((await cache.refresh(b,p))!.epoch,'epoch-new');
    wait.complete(overlay(p,2,'initial'));
    expect((await delayed)!.epoch,'epoch-new');
    fixture.switchAccount('account-b');
    expect(await cache.cached(events.binding()!,p),isNull);
    fixture.switchAccount('account-a');
    denied=true;
    final freshBinding=events.binding()!;
    await expectLater(cache.refresh(freshBinding,p),throwsA(isA<AlchemistFailure>()));
    expect(await make(fixture.make()).cached(freshBinding,p),isNull);
    denied=false;
    expect((await cache.refresh(freshBinding,p))!.epoch,'epoch-new');
    await cache.invalidate(freshBinding,p);
    expect(await cache.cached(freshBinding,p),isNull);
  });

  test('exact installed slot and frozen epoch yield atomic assessment + durable intent, lost reply replays exact body', () async {
    final f=await Fixture15.open(client:true);
    addTearDown(f.close);
    final fixture=EventsFixture(f), p=pin(), events=fixture.make(), b=events.binding()!;
    var current=overlay(p,1,'initial',state:'NO_RATINGS');
    final cache=P22RatingCache(events,canRead:(_)=>true,rpc:(_,_) async=>current);
    await cache.refresh(b,p);
    await install(fixture,p);
    final run=await start(fixture,p);
    expect(await freezeP22Rating22(events,cache,b,run,p,
      isVerifiedFactoryExecution:(_,_)=>false),isFalse);
    expect(await freezeP22Rating22(events,cache,b,run,p,
      isVerifiedFactoryExecution:(_,_)=>true),isTrue);
    current=overlay(p,2,'new-epoch',state:'NO_RATINGS');
    await cache.refresh(b,p);
    expect(await freezeP22Rating22(events,cache,b,run,p,
      isVerifiedFactoryExecution:(_,_)=>true),isFalse);
    final done=await finish(fixture,run);
    final store=Feedback22Store(f.db,owner:()=>fixture.owner,epoch:()=>fixture.generation,clientEvents:events);
    await store.saveProgramAssessment(done,{'overall':4,'comfort':5});
    final value=(await store.loadProgramAssessment(done.id))!;
    expect(value['state'],'pending');
    expect(value['target']['programId'],'program-a');
    expect(value['target']['contentId'],'slot-a');
    expect(value['target']['ratingEpochId'],'initial');
    final event=(await events.pending(b)).single;
    expect(event.body,{'eventId':value['eventId'],'target':value['target'],
      'completedAt':done.endedAt!.millisecondsSinceEpoch,'outcome':'COMPLETED',
      'answers':{'immersion':null,'comfort':5,'result':null,'overall':4}});
    await store.saveProgramAssessment(done,{'overall':4,'comfort':5});
    expect((await events.pending(b)).single.eventId,event.eventId);
    final calls=<String>[];
    Future<Map<String,dynamic>> send(String path,Map<String,dynamic> body) async {
      expect(path,'ratings/v1/ingest');calls.add(canonicalContent(body));
      if(calls.length==1) throw TimeoutException('lost reply');
      return receipt(event);
    }
    await expectLater(events.deliver(b,event,send,interrupted:()=>false),throwsA(isA<TimeoutException>()));
    final reopened=fixture.make();
    final recovered=(await reopened.pending(b)).single;
    expect(recovered.fingerprint,event.fingerprint);
    await reopened.deliver(b,recovered,send,interrupted:()=>false);
    expect(calls[0],calls[1]);
    expect(await reopened.pending(b),isEmpty);
    expect((await store.loadProgramAssessment(done.id))!['state'],'confirmed');
    expect((await store.loadProgramAssessment(done.id))!['receipt'],receipt(event));
    await reopened.deliver(b,recovered,send,interrupted:()=>false);
    expect(calls.length,2);
  });

  test('legacy and guest assessments never retrospectively enter outbox; wrong slot or interrupted run fails closed', () async {
    final f=await Fixture15.open(client:true);
    addTearDown(f.close);
    final fixture=EventsFixture(f), p=pin(), events=fixture.make(), b=events.binding()!;
    final cache=P22RatingCache(events,canRead:(_)=>true,
      rpc:(_,_) async=>overlay(p,1,'initial',state:'NO_RATINGS'));
    await cache.refresh(b,p);
    final run=await start(fixture,p);
    expect(await freezeP22Rating22(events,cache,b,run,p,
      isVerifiedFactoryExecution:(_,_)=>true),isFalse);
    final done=await finish(fixture,run);
    final store=Feedback22Store(f.db,owner:()=>fixture.owner,epoch:()=>fixture.generation,clientEvents:events);
    await store.saveProgramAssessment(done,{'overall':3});
    expect((await store.loadProgramAssessment(done.id))!['state'],'localOnly');
    await install(fixture,p);
    expect(await freezeP22Rating22(events,cache,b,done,p,
      isVerifiedFactoryExecution:(_,_)=>true),isFalse);
    await store.saveProgramAssessment(done,{'overall':3});
    expect(await events.pending(b),isEmpty);
    fixture.switchAccount(null);
    final guest=await finish(fixture,await start(fixture,p));
    await store.saveProgramAssessment(guest,{'comfort':2});
    expect((await store.loadProgramAssessment(guest.id))!['state'],'localOnly');
    fixture.switchAccount('account-a');
    expect(await store.loadProgramAssessment(guest.id),isNull);
    expect(await events.pending(events.binding()!),isEmpty);
  });

  test('contacts urgent ordering, scoped index, failed receipt and A-B-A response fence', () async {
    final f=await Fixture15.open(client:true);
    addTearDown(f.close);
    final fixture=EventsFixture(f), events=fixture.make(), b=events.binding()!;
    await events.recordContact(b);
    await events.recordContact(b,channel:'telegram');
    expect(fixture.wakes,[false,true]);
    final list=await events.pending(b);
    expect(list.map((v)=>v.body['kind']),['HANDOFF','OPENED']);
    final event=list.first;
    expect(event.body.keys.toSet(),{'eventId','kind','channel','occurredAt'});
    await expectLater(events.deliver(b,event,(_,_) async=>{...receipt(event),'eventId':'other'},
      interrupted:()=>false),throwsFormatException);
    final start=Completer<void>(), hold=Completer<Map<String,dynamic>>();
    final future=events.deliver(b,event,(_,_) {start.complete();return hold.future;},interrupted:()=>false);
    final failure=expectLater(future,throwsFormatException);
    await start.future;
    fixture.switchAccount('account-b');
    expect(await events.pending(events.binding()!),isEmpty);
    fixture.switchAccount('account-a');
    hold.complete(receipt(event));
    await failure;
    final newBinding=events.binding()!;
    expect((await events.pending(newBinding)).length,2);
    expect(await fixture.make(deployment:'other').pending(newBinding),isEmpty);
    fixture.deliver=false;
    await expectLater(events.pending(newBinding),throwsFormatException);
    fixture.deliver=true;
    await events.deliver(newBinding,event,(_,_) async=>receipt(event),interrupted:()=>false);
    expect((await events.pending(newBinding)).single.body['kind'],'OPENED');
    fixture.capture=false;
    await events.recordContact(newBinding,channel:'email');
    expect((await events.pending(newBinding)).length,1);
  });

  testWidgets('booking success only emits handoff; failed launch copies address without urgent event', (t) async {
    final f=(await t.runAsync(()=>Fixture15.open(client:true)))!;
    final fixture=EventsFixture(f), events=fixture.make();
    var launchSuccess=false, copies=0;
    try {
      await show15(t,f,Builder(builder:(ctx)=>Scaffold(body:TextButton(
        onPressed:()=>showBooking(ctx,events:events,
          launcher:(_) async=>launchSuccess,clipboard:(_) async{copies++;}),
        child:const Text('booking-test'),
      ))));
      await t.tap(find.text('booking-test'));
      await io15(t);
      final b=events.binding()!;
      var rows=(await t.runAsync(()=>events.pending(b)))!;
      expect(rows.single.body['kind'],'OPENED');
      await t.tap(find.byKey(const Key('booking-telegram')));
      await io15(t);
      expect(copies,1);
      expect((await t.runAsync(()=>events.pending(b)))!.length,1);
      launchSuccess=true;
      await t.tap(find.byKey(const Key('booking-email')));
      await io15(t);
      rows=(await t.runAsync(()=>events.pending(b)))!;
      expect(rows.length,2);
      expect(rows.first.body['kind'],'HANDOFF');
      expect(rows.first.body['channel'],'email');
      expect(fixture.wakes,[false,true]);
      expect(t.takeException(),isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
}
