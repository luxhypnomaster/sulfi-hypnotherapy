import 'package:flutter/material.dart';

import '../models/session_plan.dart' show newId;
import '../services/p22_admin_commands.dart';

String iamRoleLabel(String role, bool lead) => switch (role) {
  'OWNER' => 'OWNER — владелец',
  'ADMIN' => lead ? 'Главный ADMIN' : 'ADMIN — администратор',
  'EDITOR' => 'EDITOR — редактор',
  'CLIENT' => 'CLIENT — без доступа MASTER',
  _ => 'Неизвестная роль',
};

/// Confirmation is tied to the exact canonical account and role revision
/// actually displayed, not the current contents of the search input.
Future<P22AdminIntent?> showP22IamEditor(
  BuildContext context, P22IamAccount actor, P22IamAccount target,
) async {
  if (!actor.canEdit(target)) {
    return null;
  }
  var role = target.role, lead = target.lead;
  return showDialog<P22AdminIntent>(
    context: context,
    builder: (context) => StatefulBuilder(
      builder: (context,setState) {
        final changed = role != target.role || lead != target.lead;
        return AlertDialog(
          title: const Text('Изменить полномочия'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SelectableText('Аккаунт: ${target.accountId}'),
                Text('Редакция прав: ${target.roleVersion}'),
                Text('Сейчас: ${iamRoleLabel(target.role,target.lead)}'),
                const SizedBox(height:12),
                DropdownButton<String>(
                  key:const Key('iam-role-select'),
                  isExpanded:true,
                  value:role,
                  items:[
                    for(final option in P22IamAccount.assignable)
                      DropdownMenuItem(value:option,child:Text(iamRoleLabel(option,false))),
                  ],
                  onChanged:(value) {
                    if (value == null) {
                      return;
                    }
                    setState(() {
                      role = value;
                      if (role != 'ADMIN') {
                        lead = false;
                      }
                    });
                  },
                ),
                if (actor.role == 'OWNER' && role == 'ADMIN')
                  CheckboxListTile(
                    key:const Key('iam-lead-select'),
                    value:lead,
                    onChanged:(value)=>setState(()=>lead=value==true),
                    contentPadding:EdgeInsets.zero,
                    title:const Text('Главный ADMIN'),
                    subtitle:const Text('Разрешить управление нижестоящими ролями'),
                  ),
                Text('Будет: ${iamRoleLabel(role,lead)}'),
                if (role == 'CLIENT' && target.role != 'CLIENT')
                  const Text('Доступ MASTER будет отозван. Блокировки установок — отдельная команда; CLIENT не удаляется.'),
                const Text('Сервер проверит актуальные полномочия и редакцию прав.'),
              ],
            ),
          ),
          actions:[
            TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Отмена')),
            FilledButton(
              key:const Key('iam-confirm-role'),
              onPressed:changed ? ()=>Navigator.pop(context,actor.change(target,role,lead,newId())) : null,
              child:const Text('Подтвердить изменение'),
            ),
          ],
        );
      },
    ),
  );
}
