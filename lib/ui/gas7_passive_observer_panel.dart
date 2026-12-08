import 'dart:async';
import 'package:flutter/material.dart';
import '../services/gas7_passive_client.dart';

/// Isolated presentation for existing ADM block 7; caller supplies the
/// independently authorized cache-only GAS7 read and current identity fence.
class Gas7PassiveObserverPanel extends StatefulWidget {
  const Gas7PassiveObserverPanel({super.key, required this.read, required this.allowed, required this.identityFence, required this.targetRef});
  final Future<Map<String, dynamic>> Function() read;
  final bool Function() allowed;
  final Object? Function() identityFence;
  final String targetRef;
  @override
  State<Gas7PassiveObserverPanel> createState() => _Gas7PassiveObserverPanelState();
}
class _Gas7PassiveObserverPanelState extends State<Gas7PassiveObserverPanel> {
  Map<String, dynamic>? _value;
  Object? _fence;
  Timer? _expiry;
  bool _busy = false;
  bool _failed = false;
  @override
  void dispose() { _expiry?.cancel(); super.dispose(); }
  @override
  void didUpdateWidget(covariant Gas7PassiveObserverPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.allowed() || _fence != widget.identityFence() || oldWidget.targetRef != widget.targetRef) { _expiry?.cancel(); _value = null; _failed = false; }
  }
  Future<void> _refresh() async {
    if (_busy || !widget.allowed()) return;
    final fence = widget.identityFence();
    final target = widget.targetRef;
    _expiry?.cancel();
    setState(() { _busy = true; _failed = false; _value = null; });
    try {
      // Interactive nonce-bound Google proof may need foreground user time;
      // the client itself still bounds each HTTP operation to 15 seconds.
      final value = await widget.read().timeout(const Duration(seconds: 160));
      if (!mounted || !widget.allowed() || fence != widget.identityFence() || target != widget.targetRef) return;
      if (value['version'] != 1 || value['mode'] != 'PASSIVE' || value['targetRef'] != target) throw const FormatException('OBSERVER_PROJECTION');
      setState(() { _fence = fence; _value = value; });
      final expiry = value['validUntil'];
      final observed = value['observedAt'];
      final now = DateTime.now().millisecondsSinceEpoch;
      if (expiry is int && observed is int && observed <= now && expiry > now && expiry - observed <= 3600000) {
        _expiry = Timer(Duration(milliseconds: expiry-now), () { if (mounted) setState(() { _value = null; }); });
      }
    } catch (_) { if (mounted && widget.allowed() && fence == widget.identityFence() && target == widget.targetRef) setState(() => _failed = true); }
    finally { if (mounted) setState(() => _busy = false); }
  }
  @override
  Widget build(BuildContext context) {
    if (!widget.allowed()) return const SizedBox.shrink();
    final v = _fence == widget.identityFence() ? _value : null;
    final now = DateTime.now().millisecondsSinceEpoch;
    final observed = v?['observedAt']; final expiry = v?['validUntil'];
    final source = v?['source'];
    final fresh = observed is int && expiry is int && observed <= now && expiry > now && expiry - observed <= 3600000 && const ['PROVIDER','KV','MAINTENANCE'].contains(source);
    final state = fresh ? (v?['state']) : 'UNKNOWN';
    final label = switch (state) {'HEALTHY' => 'Готовность подтверждена', 'RUNNING_UNVERIFIED' => 'Запущен, готовность не подтверждена', 'SLEEPING' => 'Штатный сон', 'RECOVERING' => 'Восстановление провайдером', 'FAILED' => 'Подтверждённый сбой', _ => 'Состояние неизвестно'};
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Text('GAS7 · пассивный наблюдатель', style: TextStyle(fontWeight: FontWeight.bold)),
      Text(_failed ? 'Наблюдение недоступно' : label),
      if (fresh) Text('Источник: ${source == 'PROVIDER' ? 'Провайдер' : source == 'KV' ? 'KV' : 'Диагностика'} · ${DateTime.fromMillisecondsSinceEpoch(observed as int).toLocal()}'),
      if (fresh && v?['serving'] == 'ACTIVE_REVISION_CONFIRMED') const Text('Развёртывание: активная редакция подтверждена'),
      if (fresh && v?['serving'] == 'ACTIVATION_UNCONFIRMED') const Text('Развёртывание: активная редакция не подтверждена'),
      if (fresh && state == 'FAILED' && v?['notice'] is Map && (v!['notice'] as Map)['kind'] == 'CONFIRMED_FAILURE') const Text('Уведомление: обнаружен подтверждённый сбой'),
      OutlinedButton(onPressed: _busy ? null : _refresh, child: Text(_busy ? 'Чтение…' : 'Обновить показания')),
      const Text('Только наблюдение. Автоматическое восстановление отключено.'),
    ]);
  }
}

// Existing MASTER recovery block only. All displayed data is independently
// returned by GAS7 and discarded on owner/epoch change. No auto effect.
class Gas7ManualPanel extends StatefulWidget {
  const Gas7ManualPanel({super.key,required this.client});
  final Gas7PassiveClient client;
  @override
  State<Gas7ManualPanel> createState()=>_Gas7ManualPanelState();
}
class _Gas7ManualPanelState extends State<Gas7ManualPanel>{
  Object? _fence;
  Map<String,dynamic>? _pending,_preview,_offers;
  bool _busy=false,_loaded=false;
  String? _message;
  Gas7PassiveClient get c=>widget.client;
  bool get current=>mounted&&c.allowed()&&_fence==c.identityFence;
  static const terminal={'PASS','FAIL','CANCELLED'};
  Future<void> _run(Future<void> Function() work) async{
    if(_busy||!c.allowed())return;
    if(_fence!=c.identityFence){_pending=null;_preview=null;_offers=null;_loaded=false;}
    _fence=c.identityFence;
    setState((){_busy=true;_message=null;});
    try{await work();}
    catch(_){if(current)setState(()=>_message='Операция недоступна или её результат неизвестен. Повторную отправку не выполнять.');}
    finally{if(mounted)setState(()=>_busy=false);}
  }
  Future<void> _load() async{
    final p=await c.pendingRecovery();
    if(current)setState((){_pending=p;_loaded=true;});
  }
  @override
  void initState(){super.initState();WidgetsBinding.instance.addPostFrameCallback((_){if(mounted)_run(_load);});}
  Future<void> _prepare(String action) async{
    if(action=='release.update'){
      final draft=await c.releasePreparationStatus();
      if(!current)return;
      if(draft['state']=='IN_PROGRESS'){
        setState(()=>_message='GAS7: подготовка выполняется или её результат пока неизвестен. Проверьте состояние повторно.');
        return;
      }
      if(draft['state']=='PREPARED'&&draft['deliveryMode']=='ONREZA_AUTO'){
        setState(()=>_message='Архив и допуск готовы для штатного автодеплоя ONREZA. Ручная отправка не требуется.');
        return;
      }
      if(draft['state']=='NEEDS_ARCHIVE'){
        if(!await _ask('Резервирование перед обновлением','Версия: ${draft['commitSha']}\nСоздать и проверить резервную копию. Развёртывание не запускается.'))return;
        if(!current)return;
        await c.prepareReleaseArchive(draft);
        if(!current)return;
        setState(()=>_message=draft['deliveryMode']=='ONREZA_AUTO'
          ?'Архив подготовлен для штатного автодеплоя. Проверьте допуск; GAS7 не отправляет развёртывание.'
          :'Архив подготовлен. Повторно откройте подготовку обновления для независимого чтения допуска.');
        return;
      }
    }
    final p=await c.previewRecovery(action,action=='release.update'?null:Gas7PassiveClient.newRequestId());
    if(current)setState(()=>_preview=p);
  }
  Future<bool> _ask(String title,String details) async{
    if(!current)return false;
    return await showDialog<bool>(context:context,builder:(context)=>AlertDialog(
      title:Text(title),content:Text(details),actions:[
        TextButton(onPressed:()=>Navigator.pop(context,false),child:const Text('Отмена')),
        FilledButton(onPressed:()=>Navigator.pop(context,true),child:const Text('Подтвердить')),
      ]))==true&&current;
  }
  Future<void> _confirm() async{
    final intent=_preview;if(intent==null||!current)return;
    final update=intent['action']=='release.update';
    final details=update
        ?'Ветка: ${Gas7PassiveClient.releaseBranch}\nУтверждённая версия: ${intent['commitSha']}\nПоколение: ${intent['expectedGeneration']}\nGAS7 проверяет фактический архив, допуск и возможность отката.'
        :'Действие: ${intent['action']}\nВерсия: ${intent['commitSha']}\nПоколение: ${intent['expectedGeneration']}';
    if(!await _ask(update?'Управляемое обновление Protocol22':'Ручное восстановление',details))return;
    if(!current)return;
    try{final result=await c.confirmRecovery(intent);if(current)setState(()=>_message='GAS7: ${result['state']}');}
    finally{if(current){_preview=null;await _load();}}
  }
  Future<void> _status() async{
    final req=_pending?['intent']?['requestId'];if(req is! String)return;
    final result=await c.recoveryStatus(req);if(current){setState(()=>_message='GAS7: ${result['state']}');await _load();}
  }
  Future<void> _list() async{
    final result=await c.pendingEnrollmentOffers();
    if(current)setState(()=>_offers=result);
  }
  Future<void> _admit(Map offer) async{
    final head=_offers?['expectedDigest'];
    if(head is! String||offer['offerId'] is! String||offer['offerDigest'] is! String)return;
    if(!await _ask('Допустить устройство','Продукт: ${offer['product']}\nАккаунт: ${offer['subject']}\nКлюч: ${offer['keyFingerprint']}'))return;
    if(!current)return;
    // Invalidate list before sending; a lost response requires explicit
    // fresh list/readback, never automatic repeat of approval.
    setState(()=>_offers=null);
    final result=await c.admitEnrollment(offerId:offer['offerId'] as String,offerDigest:offer['offerDigest'] as String,
      expectedDigest:head,requestId:Gas7PassiveClient.newRequestId());
    if(current)setState(()=>_message='Допуск: ${result['state']}');
  }
  @override
  Widget build(BuildContext context){
    if(!c.allowed())return const SizedBox.shrink();
    final same=_fence==c.identityFence,p=same?_pending:null,preview=same?_preview:null,offers=same?_offers:null;
    final unresolved=p!=null&&!terminal.contains(p['state']);
    final canPrepare=same&&_loaded&&!unresolved&&!_busy;
    return Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      const Text('Ручное управление GAS7',style:TextStyle(fontWeight:FontWeight.bold)),
      const Text('GAS7 AUTO OFF. Штатный автодеплой ONREZA сохраняется. Ручные действия требуют подтверждения.'),
      if(!same||!_loaded)OutlinedButton(onPressed:_busy?null:()=>_run(_load),child:const Text('Прочитать локальную операцию')),
      if(p!=null)Text('Операция: ${p['intent']['requestId']} · ${p['state']}'),
      if(p!=null)OutlinedButton(key:const Key('gas6-status'),onPressed:_busy?null:()=>_run(_status),child:const Text('Проверить состояние операции')),
      OutlinedButton(key:const Key('gas6-start'),onPressed:canPrepare?()=>_run(()=>_prepare('recovery.redeploy')):null,child:const Text('Подготовить перезапуск')),
      OutlinedButton(onPressed:canPrepare?()=>_run(()=>_prepare('recovery.activate-release')):null,child:const Text('Подготовить восстановление версии')),
      if(c.releaseUpdateEnabled)
        OutlinedButton(onPressed:canPrepare?()=>_run(()=>_prepare('release.update')):null,child:const Text('Подготовить обновление Protocol22')),
      if(preview!=null)...[
        if(preview['action']=='release.update')...[
          const Text('Ветка: release/protocol22'),
        ],
        Text('Версия: ${preview['commitSha']} · поколение: ${preview['expectedGeneration']}'),
        OutlinedButton(onPressed:_busy?null:()=>_run(_confirm),child:const Text('Подтвердить точное действие')),
      ],
      const Divider(),
      const Text('Допуски устройств R1',style:TextStyle(fontWeight:FontWeight.bold)),
      OutlinedButton(onPressed:_busy?null:()=>_run(_list),child:const Text('Получить заявки')),
      if(offers?['offers'] is List)
        for(final raw in offers!['offers'] as List)
          if(raw is Map)ListTile(title:Text('${raw['product']} · ${raw['subject']}'),
            subtitle:Text('${raw['packageName']}'),trailing:OutlinedButton(onPressed:_busy?null:()=>_run(()=>_admit(raw)),child:const Text('Допустить'))),
      if(_busy)const LinearProgressIndicator(),
      if(same&&_message!=null)Text(_message!),
    ]);
  }
}
