import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/p22_admin_commands.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/ui/p22_iam_editor.dart';
import 'package:sulfi_hypnotherapy/ui/notification_permission.dart';

import 'support/task15_fixture.dart';

P22IamAccount principal(String id,String role,{bool lead=false,int version=1}) =>
    P22IamAccount({'accountId':id,'role':role,'roleVersion':version,'canManageSubordinateRoles':lead});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('G8 strict hierarchy, canonical actor binding and durable exact command encoding', () {
    final owner=principal('owner-a','OWNER'), ownerB=principal('owner-b','OWNER');
    final lead=principal('lead-a','ADMIN',lead:true), otherLead=principal('lead-b','ADMIN',lead:true);
    final admin=principal('admin-a','ADMIN'), editor=principal('editor-a','EDITOR');
    final client=principal('client-a','CLIENT');
    expect(owner.canEdit(owner),isFalse);
    expect(owner.canEdit(ownerB),isFalse);
    expect(owner.canEdit(lead),isTrue);
    expect(lead.canEdit(otherLead),isFalse);
    expect(lead.canEdit(owner),isFalse);
    expect(lead.canEdit(admin),isTrue);
    expect(admin.canEdit(editor),isFalse);
    expect(client.canEdit(editor),isFalse);
    expect(()=>owner.change(editor,'OWNER',false,'test'),throwsFormatException);
    expect(()=>lead.change(editor,'ADMIN',true,'test'),throwsFormatException);
    expect(()=>owner.change(editor,'EDITOR',false,'test'),throwsFormatException);
    final intent=owner.change(client,'ADMIN',true,'g8-grant');
    expect(intent.actorAccountId,'owner-a');
    expect(intent.body,{'requestId':'g8-grant','accountId':'client-a','expectedRoleVersion':1,
      'role':'ADMIN','canManageSubordinateRoles':true});
    expect(P22AdminIntent.decode(intent.encode()).encode(),intent.encode());
    expect(intent.provenNoncommit(409,'IAM_ROLE_VERSION_CHANGED'),isTrue);
    expect(intent.provenNoncommit(403,'IAM_ROLE_DENIED'),isFalse);
    expect(()=>P22IamAccount({'accountId':'x','role':'CLIENT','roleVersion':1,'canManageSubordinateRoles':true}),throwsFormatException);
  });

  test('G8 verifies exact receipt actor, account, role, lead and revision', () {
    final now=DateTime.utc(2026,12,2);
    final owner=principal('owner','OWNER'), target=principal('target','CLIENT',version:7);
    final intent=owner.change(target,'ADMIN',true,'g8-grant');
    final receipt=<String,dynamic>{
      'source':'authoritative-sql','receiptId':'iam-role:${List.filled(64,'a').join()}',
      'requestId':'g8-grant','changed':true,'previous':target.toMap(),
      'account':principal('target','ADMIN',lead:true,version:8).toMap(),
      'actorAccountId':'owner','observedAt':now.toIso8601String(),
    };
    intent.verifyReceipt(receipt,now,actorAccountId:'owner');
    for(final bad in [
      {...receipt,'actorAccountId':'other'},
      {...receipt,'changed':false},
      {...receipt,'account':principal('target','ADMIN',version:8).toMap()},
      {...receipt,'account':principal('target','ADMIN',lead:true,version:9).toMap()},
      {...receipt,'previous':principal('target','CLIENT',version:6).toMap()},
      {...receipt,'account':principal('wrong','ADMIN',lead:true,version:8).toMap()},
    ]) {
      expect(()=>intent.verifyReceipt(bad,now,actorAccountId:'owner'),throwsFormatException);
    }
    expect(()=>intent.verifyReceipt(receipt,now,actorAccountId:'other'),throwsFormatException);
  });

  test('G8 IAM write default off and CLIENT build cannot send mutation', () async {
    final f=await Fixture15.open(client:true);
    addTearDown(f.close);
    var requests=0;
    final client=P22StagingClient(db:f.db,owner:()=> 'account',epoch:()=>1,
      googleCredential:() async=>'fixture',request:(_,_,_,_) async {
        requests++;throw StateError('must not send');
      });
    final intent=principal('owner','OWNER').change(principal('target','CLIENT'),'EDITOR',false,'off');
    await expectLater(client.runAdminCommand(intent),throwsA(isA<AlchemistFailure>()));
    expect(requests,0);
    expect(await client.pendingAdminCommand(),isNull);
  },skip:P22StagingClient.iamWritesEnabled);

  testWidgets('G8 explicit role editor confirms selected account, owner-only lead checkbox', (t) async {
    P22AdminIntent? result;
    final actor=principal('owner','OWNER'), target=principal('target','ADMIN',version:4);
    await t.pumpWidget(MaterialApp(home:Builder(builder:(context)=>Scaffold(body:
      TextButton(onPressed:() async {
        result=await showP22IamEditor(context,actor,target);
      },child:const Text('edit')),
    ))));
    await t.tap(find.text('edit'));
    await t.pumpAndSettle();
    expect(find.text('Аккаунт: target'),findsOneWidget);
    expect(t.widget<FilledButton>(find.byKey(const Key('iam-confirm-role'))).onPressed,isNull);
    await t.tap(find.byKey(const Key('iam-lead-select')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('iam-confirm-role')));
    await t.pumpAndSettle();
    expect(result!.actorAccountId,'owner');
    expect(result!.body['accountId'],'target');
    expect(result!.body['expectedRoleVersion'],4);
    expect(result!.body['canManageSubordinateRoles'],isTrue);
  });

  testWidgets('G8 permission refusal leaves UI usable and settings can open', (t) async {
    const channel=MethodChannel('fixture/permission');
    const permission=NotificationPermissionUi(channel:channel,supported:true);
    var granted=false,opened=0,offers=0;
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel,(call) async {
      switch(call.method) {
        case 'status':return granted;
        case 'settings':opened++;return null;
        case 'offer':offers++;return false;
        default:throw StateError(call.method);
      }
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    expect(await permission.offerOnce(),isFalse);
    expect(offers,1);
    await t.pumpWidget(const MaterialApp(home:Scaffold(body:NotificationPermissionSettings(permission:permission))));
    await t.pumpAndSettle();
    expect(find.text('Отключены. Локальные функции доступны.'),findsOneWidget);
    await t.tap(find.byKey(const Key('notification-settings')));
    await t.pumpAndSettle();
    expect(opened,1);
    granted=true;
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    expect(find.text('Разрешены'),findsOneWidget);
    expect(offers,1);
  });
}
