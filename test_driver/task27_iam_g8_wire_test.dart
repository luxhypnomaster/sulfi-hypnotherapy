import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_admin_commands.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import '../test/support/task15_fixture.dart';

class _Local extends HttpOverrides {}

class _IamWire {
  _IamWire(this.child,this.lines,this.drain,this.port,this.now);
  final Process child;
  final StreamIterator<String> lines;
  final Future<void> drain;
  final int port;
  final DateTime now;
  final http = _Local().createHttpClient(null)..findProxy=(_)=>'DIRECT';
  final sent = <String>[];
  String account='fixture-owner-a';
  int epoch=1;
  bool loseReply=false;

  static Future<_IamWire> open() async {
    final child=await Process.start('node',[
      'server/alchemist/onreza26/test/fixtures/admin_iam_flutter_g8.mjs',
    ],environment:{'P22_TEST_FLUTTER':'loopback-only'});
    final lines=StreamIterator(child.stdout.transform(utf8.decoder).transform(const LineSplitter()));
    final drain=child.stderr.transform(utf8.decoder).forEach(stderr.write);
    try {
      if(!await lines.moveNext().timeout(const Duration(seconds:30))) {
        throw StateError('G8 fixture did not start');
      }
      final initial=jsonDecode(lines.current) as Map;
      return _IamWire(child,lines,drain,initial['port'] as int,
        DateTime.fromMillisecondsSinceEpoch(initial['now'] as int,isUtc:true));
    } catch (_) {
      child.kill();
      await lines.cancel();
      await drain;
      rethrow;
    }
  }

  Future<DiaryResponse> send(String path, Map<String,String> headers, String body) async {
    final req=await http.postUrl(Uri.http('127.0.0.1:$port',path));
    req.persistentConnection=false;
    req.followRedirects=false;
    headers.forEach(req.headers.set);
    final bytes=utf8.encode(body);
    req.contentLength=bytes.length;
    req.add(bytes);
    final res=await req.close();
    return DiaryResponse(res.statusCode,await res.transform(utf8.decoder).join());
  }

  Future<Map<String,dynamic>> login(String who) async {
    final res=await send('/_staging/session/google',{'Authorization':'Bearer $who','Content-Type':'application/json'},
      jsonEncode({'installationId':'fixture-install-$who','requestId':'fixture-login-$who'}));
    expect(res.status,200,reason:res.body);
    return Map<String,dynamic>.from(jsonDecode(res.body) as Map);
  }

  P22StagingClient client(Fixture15 f) => P22StagingClient(
    db:f.db,owner:()=>account,epoch:()=>epoch,clock:()=>now,
    googleCredential:() async=>account,
    request:(method,uri,headers,body) async {
      expect(method,'POST');
      expect(uri.host,P22StagingClient.host);
      final result=await send(uri.path,headers,body!);
      if(uri.path=='/_staging/admin/iam-role') {
        sent.add(body);
        if(loseReply && result.status==200) {
          loseReply=false;
          throw const SocketException('controlled lost response after SQL');
        }
      }
      return result;
    });

  void switchAccount(String value) {account=value;epoch++;}

  Future<void> close() async {
    http.close(force:true);
    await child.stdin.close();
    try {
      expect(await child.exitCode.timeout(const Duration(seconds:10)),0);
    } finally {
      child.kill();
      await lines.cancel();
      await drain;
    }
  }
}

Future<P22IamAccount> lookup(P22StagingClient client,String email) async {
  final raw=await client.adminDetail(P22AdminDetail.lookup,{
    'by':'verifiedEmail','value':email,
  });
  return P22IamAccount(raw['account'] as Map);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('G8 real SQL owner assigns lead, exact lost-response replay, lead manages lower roles and ordinary admin cannot mutate', () async {
    final wire=await _IamWire.open();
    addTearDown(wire.close);
    final f=await Fixture15.open();
    addTearDown(f.close);
    await wire.login('fixture-lead');
    await wire.login('fixture-editor');
    await wire.login('fixture-other');
    await wire.login('fixture-owner-b');
    var client=wire.client(f);
    final owner=await client.iamActor();
    expect(owner.role,'OWNER');
    final leadBefore=await lookup(client,'fixture-lead@sample.invalid');
    final editorBefore=await lookup(client,'fixture-editor@sample.invalid');
    final otherOwner=await lookup(client,'fixture-owner-b@sample.invalid');
    expect(owner.canEdit(otherOwner),isFalse);
    final change=owner.change(leadBefore,'ADMIN',true,'g8-lead-role');
    wire.loseReply=true;
    await expectLater(client.runAdminCommand(change),throwsA(isA<SocketException>()));
    expect((await client.pendingAdminCommand())!.encode(),change.encode());
    final applied=await lookup(client,'fixture-lead@sample.invalid');
    expect(applied.role,'ADMIN');
    expect(applied.lead,isTrue);
    expect(applied.roleVersion,leadBefore.roleVersion+1);
    wire.switchAccount('fixture-owner-b');
    expect(await client.pendingAdminCommand(),isNull);
    await expectLater(client.runAdminCommand(change),throwsA(isA<AlchemistFailure>()));
    expect(wire.sent.length,1);
    wire.switchAccount('fixture-owner-a');
    client=wire.client(f);
    final replay=await client.runAdminCommand((await client.pendingAdminCommand())!);
    expect(replay['changed'],isTrue);
    expect(replay['account'],applied.toMap());
    expect(wire.sent[0],wire.sent[1]);
    expect(await client.pendingAdminCommand(),isNull);
    final stale=owner.change(leadBefore,'EDITOR',false,'g8-stale-role');
    await expectLater(client.runAdminCommand(stale),throwsA(isA<AlchemistFailure>().having(
      (e)=>e.code,'code','IAM_ROLE_VERSION_CHANGED')));
    expect(await client.pendingAdminCommand(),isNull);
    wire.switchAccount('fixture-lead');
    final lead=await client.iamActor();
    expect(lead.lead,isTrue);
    expect(lead.canEdit(owner),isFalse);
    expect(lead.canEdit(editorBefore),isTrue);
    final promote=lead.change(editorBefore,'ADMIN',false,'g8-ordinary-admin');
    await client.runAdminCommand(promote);
    final ordinary=await lookup(client,'fixture-editor@sample.invalid');
    expect(ordinary.role,'ADMIN');
    expect(ordinary.lead,isFalse);
    wire.switchAccount('fixture-editor');
    final actual=await client.iamActor();
    expect(actual.canManage,isFalse);
    final other=await lookup(client,'fixture-other@sample.invalid');
    final forged=P22AdminIntent(P22AdminCommand.iamRole,{
      'requestId':'g8-forged','accountId':other.accountId,
      'expectedRoleVersion':other.roleVersion,'role':'EDITOR',
      'canManageSubordinateRoles':false,
    },actorAccountId:actual.accountId);
    final count=wire.sent.length;
    await expectLater(client.runAdminCommand(forged),throwsA(isA<AlchemistFailure>()));
    expect(wire.sent.length,count);
    expect(await client.pendingAdminCommand(),isNull);
    wire.switchAccount('fixture-lead');
    final current=await client.iamActor();
    final revoke=current.change(ordinary,'CLIENT',false,'g8-revoke-admin');
    await client.runAdminCommand(revoke);
    expect((await lookup(client,'fixture-editor@sample.invalid')).role,'CLIENT');
    // Server authority, not the old local card, decides after revocation.
    wire.switchAccount('fixture-editor');
    await expectLater(client.iamActor(),throwsA(isA<AlchemistFailure>()));
  },skip:!P22StagingClient.iamWritesEnabled);
}
