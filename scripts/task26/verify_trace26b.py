"""Audit saved native observations, not a replacement for provider/Android tests."""
import json
import sys
from pathlib import Path

def verify(path):
    events = json.loads(Path(path).read_text())
    calls = [e['result'] for e in events if e.get('op') in ('native', 'closure_check')]
    expected = [
        ('capabilities',401), ('capabilities',422), ('cleanup',200),
        ('capabilities',200), ('seed',200), ('sweep-v1',200),
        ('publish-v3',200), ('late-v1',200), ('sweep-v1',200),
        ('invalid',200), ('no-ttl-create',200), ('no-ttl-recover',200),
        ('select',200), ('cleanup',200), ('select',200), ('select',403),
    ]
    assert [(c['step'],c['httpStatus']) for c in calls] == expected
    assert [c['requestNumber'] for c in calls] == list(range(1,17))
    assert calls[0]['authorizationPresent'] is False
    assert calls[1]['operation'] == 'not-an-operation'
    for i in (2,13):
        assert calls[i]['body']['status'] == 'CLEANUP_VERIFIED'
        assert calls[i]['body']['verifiedMiss'] == 8
        assert calls[i]['body']['residualLabels'] == []
    assert calls[3]['body']['complete'] is True
    assert calls[4]['body']['pages'] == 2
    assert calls[4]['body']['ignoredNeighborOrDiagnostic'] == 1
    for i,revision in ((4,2),(5,2),(6,3),(7,3),(8,3),(9,3),(12,3)):
        b=calls[i]['body']
        assert b['complete'] and b['selected']['revision']==revision
        assert b['sqlFreshnessGuaranteed'] is False
        assert b['globalConsistencyGuaranteed'] is False
    assert calls[6]['body']['selected']['hash'] == calls[7]['body']['selected']['hash'] == calls[12]['body']['selected']['hash']
    assert all(calls[i]['body']['deletedV1'] for i in (5,8))
    assert calls[9]['body']['invalid'] == 2 and calls[9]['body']['pages'] == 3
    assert calls[9]['body']['invalidFixturesRemoved'] and calls[9]['body']['missingObjectRejected']
    assert calls[10]['body']['status']=='NO_TTL_WRITE_VERIFIED'
    assert calls[11]['body']['status']=='NO_TTL_RECOVERY_VERIFIED' and calls[11]['body']['wasPresent']
    assert calls[14]['body']['status']=='NO_VALID_OBJECT'  # config had not propagated yet
    assert calls[-1]['body']['error']=='DIAGNOSTIC_WINDOW_CLOSED'
    points=[e['result'] for e in events if e.get('op')=='observe']
    assert len(points)==2 and all(p['sqlObserved']=='stopped' and p['sqlDesired']=='stopped' for p in points)
    assert all(p['computeIntervalCoverage']=='UNAVAILABLE' and p['sqlIntervalCoverage']=='POINT_ONLY' for p in points)
    inventory=[e['result'] for e in events if e.get('op')=='final_inventory'][-1]
    assert inventory['oneExistingService'] and inventory['sameSQL'] and inventory['sameNewDeployment']
    assert inventory['phase']=='FINISHED' and inventory['result']=='SUCCEEDED'
    assert inventory['HOBBY_ACTIVE'] and inventory['settlementMode']=='NOT_REQUIRED'
    return {'status':'PASS_SAVED_OBSERVATIONS_AUDIT','nativeHTTP':len(calls),'cleanupMisses':8,'noWake':'PARTIAL_INSUFFICIENT_INTERVAL_TELEMETRY','testsArePhysicalAndroid':False}

if __name__=='__main__':
    print(json.dumps(verify(sys.argv[1]),indent=2))
