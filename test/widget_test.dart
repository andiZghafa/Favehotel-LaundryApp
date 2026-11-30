import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:laundry_app/main.dart';
import 'package:laundry_app/page/monthly_recap_screen.dart';

void main() {
  testWidgets('App boots and renders splash screen header', (WidgetTester tester) async {
    await tester.pumpWidget(const MyApp());
    expect(find.text('Housekeeping Logbook'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 2000));
    await tester.pumpAndSettle();
  });

  testWidgets('Monthly recap screen renders PIN lock cleanly at 360x640 mobile size', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(const MaterialApp(home: MonthlyRecapScreen()));
    await tester.pumpAndSettle();

    expect(find.text('Rekap Bulanan'), findsOneWidget);
    expect(find.text('Verifikasi Staf Housekeeping'), findsOneWidget);
    expect(find.text('Buka Rekap Bulanan'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
