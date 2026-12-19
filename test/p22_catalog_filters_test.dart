import 'package:flutter_test/flutter_test.dart';
import '../lib/ui/alchemist_store_screen.dart';
import '../lib/services/p22_staging_client.dart';

void main() {
  test('delayed catalogue reads cannot cross account or identity epoch', () async {
    final started = (1, 1, 'account-A', 7);
    var current = started;
    final pending = Future<void>.microtask(() {});
    current = (2, 2, 'account-B', 8);
    await pending;
    expect(p22ReadIsCurrent(started,current),isFalse);
    expect(p22ReadIsCurrent(started,(1,1,'account-A',8)),isFalse);
    expect(p22ReadIsCurrent(started,(1,2,'account-A',7)),isFalse);
    expect(p22ReadIsCurrent(started,(1,1,'account-B',7)),isFalse);
    expect(p22ReadIsCurrent(started,started),isTrue);
  });
  final item = <String,dynamic>{
    'contentId':'fixture', 'type':'module',
    'card':{'title':'Дыхание','shortAnnotation':'Релаксация','categoryIds':['breath'],'tags':['calm']},
  };
  test('combined filters match title annotation type category and tag', () {
    expect(p22MatchesFilters(item,kind:'module',query:' ДЫХАНИЕ ',category:'breath',tag:'calm'),isTrue);
    expect(p22MatchesFilters(item,query:'релаксация'),isTrue);
    expect(p22MatchesFilters(item,kind:'track'),isFalse);
    expect(p22MatchesFilters(item,category:'other'),isFalse);
    expect(p22MatchesFilters(item,tag:'other'),isFalse);
    expect(p22MatchesFilters(item,query:'other'),isFalse);
  });
  test('flat catalogue metadata is supported', () {
    expect(p22MatchesFilters({'title':'Track','type':'track','tags':['x']},kind:'track',query:'track',tag:'x'),isTrue);
    expect(p22MatchesFilters({'title':'Track'},category:'x'),isFalse);
  });
  test('unsupported course and capsule actions are hidden', () {
    final course = {'contentId':'c','course':{'schemaVersion':2}};
    final capsule = {'contentId':'p','capsuleV2':{}};
    expect(p22CanInstall(course,{}),isFalse);
    expect(p22CanInstall(capsule,{}),isFalse);
    expect(p22CanInstall({'course':{'schemaVersion':1},'contentId':'old'},{}),isFalse);
    expect(p22CanInstall({},{}),isFalse);
    expect(p22CanInstall(item,{}),isTrue);
  });
}
