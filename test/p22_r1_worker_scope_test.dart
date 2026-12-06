import 'package:flutter_test/flutter_test.dart';
import '../lib/services/transfer_worker.dart';
void main(){
 test('headless R1 permits only existing CLIENT download/catalog/event tasks',(){
  for(final task in [
    {'kind':'p22FilesV2','direction':'download'},
    {'kind':'p22Package','command':{'direction':'download'}},
    {'kind':'catalogP22Staging'},{'kind':'p22ClientEvent'},
  ]){
   expect(r1ClientBackgroundTask({'download':task}),isTrue);
  }
  for(final task in [
    {'kind':'p22FilesV2','direction':'upload'},
    {'kind':'p22Package','command':{'direction':'upload'}},
    {'kind':'p22Package'},{'kind':'p22CoursePublishV2'},
    {'kind':'projectMetadata22'},{'kind':'media'},
  ]){
   expect(r1ClientBackgroundTask({'download':task}),isFalse);
  }
 });
}
