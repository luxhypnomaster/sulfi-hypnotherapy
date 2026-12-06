import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'catalog_snapshot_sync.dart';
import 'p22_capsule_meta.dart';
import 'p22_staging_client.dart';
import 'p22_v2_transfer.dart';

class P22V2Course {
  P22V2Course(this.files);
  final P22V2Transfer files;
  P22StagingClient get _client => files.client;

  Future<({Map<String, dynamic> head, List<Map<String, dynamic>> items})>
  catalogue() async {
    final head = await _client.head(P22StagingClient.scope);
    final snapshot = await _client.snapshot(
      P22StagingClient.scope,
      head['snapshotId'],
    );
    CatalogSnapshotSync.verify(head, snapshot, P22StagingClient.scope);
    return (head: head, items: p22List(snapshot['items']).map(p22Map).toList());
  }

  Future<
    ({
      Map<String, dynamic> definition,
      Map<String, Map<String, dynamic>> access,
    })
  >
  load(String courseId) async {
    final result = await _client.courseV2Get(courseId);
    final entry = p22Map(result['entry']), head = p22Map(result['head']);
    if (result['source'] != 'authoritative-sql' ||
        entry['contentId'] != courseId ||
        !p22Sha(entry['revisionId'])) {
      throw const FormatException('V2_COURSE');
    }
    final course = p22Map(entry['course']);
    if (course['schemaVersion'] != 2 ||
        entry['sha256'] !=
            contentDigest({'courseId': courseId, 'course': course})) {
      throw const FormatException('V2_COURSE');
    }
    final snapshot = await _client.snapshot(
      P22StagingClient.scope,
      head['snapshotId'],
    );
    CatalogSnapshotSync.verify(head, snapshot, P22StagingClient.scope);
    final items = {
      for (final item in p22List(snapshot['items']).map(p22Map))
        item['contentId']: item,
    };
    if (!p22Equal(items[courseId], entry)) {
      throw const FormatException('V2_COURSE');
    }
    final programs = <Map<String, dynamic>>[],
        access = <String, Map<String, dynamic>>{};
    final dependencies = <Map<String, dynamic>>[], steps = <String>{};
    for (final step in p22List(course['programs']).map(p22Map)) {
      final pin = p22Map(step['pin']), item = items[pin['contentId']];
      final id = step['programId'], stepId = step['stepId'];
      if (item == null ||
          !p22Id(id) ||
          !p22Id(stepId) ||
          !steps.add(stepId as String) ||
          access.containsKey(id) ||
          !p22Equal(p22Pin(item), pin)) {
        throw const FormatException('V2_COURSE_PIN');
      }
      final root = p22Map(p22List(item['capsuleV2']['roots']).single);
      if (root['type'] != 'template' || root['logicalId'] != id) {
        throw const FormatException('V2_COURSE_PIN');
      }
      dependencies.add({...pin}..remove('closureHash'));
      programs.add({
        'contentId': id,
        'revisionId': pin['revisionId'],
        'sha256': pin['sha256'],
      });
      access[id as String] = {
        'entitled': true,
        'title': item['title'],
        'v2Root': root,
        'baseSnapshotId': head['snapshotId'],
        'v2Course': {
          'courseId': courseId,
          'courseRevisionId': entry['revisionId'],
          'stepId': stepId,
          'pin': pin,
        },
      };
    }
    if (programs.isEmpty || !p22Equal(dependencies, entry['dependencies'])) {
      throw const FormatException('V2_COURSE_PIN');
    }
    return (
      definition: {
        'contentId': courseId,
        'revisionId': entry['revisionId'],
        'title': course['title'],
        'annotation': course['annotation'],
        'description': course['description'],
        'programs': programs,
      },
      access: access,
    );
  }

  Future<Map<String, dynamic>> publish(Map<String, dynamic> body) async {
    if (!(await _client.contentCapabilities()).contains(p22CoursesCapability)) {
      throw AlchemistFailure.server(409, 'V2_CAPABILITY_REQUIRED');
    }
    if(body['schemaVersion']==2){
      _client.requireProjectionEffects();
      if(body['expectedSnapshotId'] is! String||body['expectedProjectionId'] is! String||
          body['editorial'] is! Map)throw const FormatException('PROJECTION_COURSE_REQUEST');
    }
    final result = await _client.courseV2Publish(body);
    final head = p22Map(result['head']), version = head['catalogRevision'];
    final revision = body['expectedCatalogRevision'] as int;
    if (result['source'] != 'authoritative-sql' ||
        result['requestId'] != body['requestId'] ||
        result['courseId'] != body['courseId'] ||
        !p22Sha(result['courseRevisionId']) ||
        result['receiptId'] is! String ||
        !RegExp(r'^course-publication-v2:[a-f0-9]{64}$')
            .hasMatch(result['receiptId']) ||
        head['scope'] != P22StagingClient.scope ||
        !p22Sha(head['snapshotHash']) ||
        head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
        version is! int ||
        version < revision ||
        version > revision + 1) {
      throw const FormatException('V2_COURSE_RECEIPT');
    }
    if(body['schemaVersion']==2){
      final p=p22Map(result['projectionHead']);
      if(p['schemaVersion']!=2||p['baseSnapshotId']!=head['snapshotId']||
          p['catalogRevision']!=head['catalogRevision']||
          !p22Equal(result['projectionEditorial'],body['editorial'])){
        throw const FormatException('PROJECTION_COURSE_RECEIPT');
      }
    }
    return result;
  }

  Future<VerifiedCatalogProjection> projection() => readCurrentProjection(
    transport:_client,headV2:_client.headV2,snapshotV2:_client.snapshotV2,
    owner:_client.owner,epoch:_client.epoch);
}
