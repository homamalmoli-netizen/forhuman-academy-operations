// Original ForHuman questions, not copied from the METRO e-training.
// Sources and limits of the coverage: docs/HACCP-PRUEFUNGSFRAGEN.md.
// Each stable key survives reseeding and operator edits; answers[0] is correct.
const Q=(key,de,en,ar)=>({key,langs:{de,en,ar}});
export const HACCP_BANK={
 'reinigung:1':[
 Q('hazards',['Was ist der erste Schritt einer HACCP-Gefahrenanalyse?','Ermitteln, wo Lebensmittel gefährdet sein können','Nur den Reinigungsplan unterschreiben','Grenzwerte aus dem Gedächtnis wählen','Gefahrenanalyse ist die Grundlage für passende Kontrollen.'],
 ['What comes first in a HACCP hazard analysis?','Identify where food may be put at risk','Only sign the cleaning schedule','Choose limits from memory','Hazard analysis is the basis for suitable checks.'],
 ['ما الخطوة الأولى في تحليل مخاطر هاسب؟','تحديد أين يمكن أن يتعرض الغذاء للخطر','توقيع جدول التنظيف فقط','اختيار الحدود من الذاكرة','تحليل المخاطر أساس اختيار الرقابة المناسبة.']),
 Q('ccp',['Wer bestimmt die kritischen Kontrollpunkte für einen Produktionsablauf?','Der Betrieb anhand seiner geprüften Gefahrenanalyse','Der Mitarbeiter nach Gefühl','Der Lieferant ohne Prüfung','Nicht jeder Reinigungsschritt ist automatisch ein CCP.'],
 ['Who determines the critical control points for a production process?','The business using its reviewed hazard analysis','An employee by instinct','The supplier without assessment','Not every cleaning step is automatically a CCP.'],
 ['من يحدد نقاط التحكم الحرجة لعملية الإنتاج؟','المنشأة حسب تحليل المخاطر الذي تمت مراجعته','الموظف حسب إحساسه','المورد دون تقييم','ليست كل خطوة تنظيف نقطة تحكم حرجة تلقائياً.']),
 Q('limit',['Eine Vorschrift für einen kritischen Grenzwert fehlt. Wie handelst du?','Keine Zahl erfinden; Leitung und freigegebenen Filialplan hinzuziehen','Den Wert eines anderen Geräts übernehmen','Den Wert schätzen und weiterarbeiten','Für jeden kritischen Punkt ist eine fachlich bestätigte Grenze erforderlich.'],
 ['A critical limit is missing from your instructions. What do you do?','Do not invent it; ask management and consult the approved branch plan','Use a different machine’s limit','Estimate and continue','The limit for each critical point must be properly validated.'],
 ['لا توجد قيمة حد حرجة في تعليماتك. ماذا تفعل؟','لا أخترع قيمة؛ أرجع للإدارة والخطة المعتمدة للفرع','أنقل قيمة جهاز آخر','أخمّن القيمة وأواصل العمل','يجب اعتماد الحد لكل نقطة حرجة بصورة مهنية.']),
 Q('monitor',['Was gehört zu einer zuverlässigen Kontrolle?','Tatsächlichen Messwert am richtigen Kontrollpunkt zur vorgesehenen Zeit dokumentieren','Vorab einen erwarteten Wert eintragen','Nur dann messen, wenn eine Kontrolle angekündigt ist','Kontrollen müssen den tatsächlichen Zustand zeigen.'],
 ['What makes a check reliable?','Record the actual reading at the correct point and scheduled time','Enter an expected value in advance','Measure only before announced inspections','Checks must reflect the actual condition.'],
 ['ما الذي يجعل الرقابة موثوقة؟','تسجيل القيمة المقاسة فعلياً عند النقطة الصحيحة والوقت المحدد','إدخال قيمة متوقعة مسبقاً','القياس فقط عند الإعلان عن التفتيش','يجب أن تعكس الرقابة الحالة الفعلية.']),
 Q('corrective',['Ein kritischer Messwert liegt außerhalb der freigegebenen Vorgabe. Was ist richtig?','Betroffene Ware nicht freigeben, sofort melden und die vorgesehene Korrektur dokumentieren','Den Wert berichtigen, damit er passt','Die Ware ausgeben und später melden','Abweichungen erfordern eine nachvollziehbare Maßnahme.'],
 ['A critical reading is outside the approved limit. What is correct?','Do not release affected food; report immediately and record the specified correction','Change the value so it fits','Serve the food and report later','Deviations require a traceable corrective action.'],
 ['قيمة حرجة خارج الحد المعتمد. ما التصرف الصحيح؟','لا أفرج عن الغذاء المعني؛ أبلغ فوراً وأوثق الإجراء التصحيحي المحدد','أغيّر القيمة لتناسب الحد','أقدّم الغذاء وأبلغ لاحقاً','الانحراف يحتاج إلى إجراء تصحيحي قابل للتتبع.']),
 Q('verification',['Wie prüft die Leitung, ob eine Korrektur wirklich erfolgreich war?','Wirksamkeit anhand der vorgesehenen Nachkontrolle überprüfen und festhalten','Nur den Eintrag löschen','Ohne Kontrolle freigeben','Eine Korrektur ist nicht automatisch ein Nachweis ihrer Wirksamkeit.'],
 ['How does management know a corrective action worked?','Check its effectiveness using the planned verification and record it','Just delete the entry','Release without checking','A corrective action alone does not prove effectiveness.'],
 ['كيف تتحقق الإدارة من نجاح التصحيح؟','تتحقق من فعاليته بالفحص اللاحق المحدد وتوثق النتيجة','تحذف السجل فقط','تفرج دون فحص','الإجراء التصحيحي وحده لا يثبت فعاليته.']),
 Q('records',['Warum werden Messungen und Korrekturen mit Datum und verantwortlicher Person gespeichert?','Damit der Ablauf und die Entscheidungen nachvollziehbar sind','Nur um mehr Papier zu haben','Damit andere Mitarbeiter nachträglich Werte erfinden können','Aufzeichnungen belegen, was tatsächlich kontrolliert und getan wurde.'],
 ['Why are readings and corrections recorded with the date and responsible person?','So the process and decisions can be traced','Only to create paperwork','So others can invent values later','Records show what was actually checked and done.'],
 ['لماذا تُحفظ القياسات والتصحيحات مع التاريخ والشخص المسؤول؟','لتتبع العملية والقرارات','فقط لزيادة الأوراق','ليخترع الآخرون قيماً لاحقاً','السجلات تثبت ما تم فحصه وتنفيذه فعلياً.'])
 ],
 'reinigung:2':[
 Q('photos',['Der Reinigungsplan fordert einen Nachweis, aber die Fläche ist noch verschmutzt. Was tust du?','Nach Vorgabe nachreinigen und den tatsächlichen Zustand dokumentieren','Ein altes Foto verwenden','Erledigt bestätigen, obwohl noch Schmutz da ist','Fotos ersetzen keine Durchführung oder Prüfung.'],
 ['The cleaning plan needs evidence, but the surface is still dirty. What do you do?','Reclean as instructed and record the actual condition','Use an old photo','Mark done despite dirt','Photos do not replace carrying out or checking the task.'],
 ['خطة التنظيف تتطلب دليلاً لكن السطح ما زال متسخاً. ماذا تفعل؟','أعيد التنظيف حسب التعليمات وأوثق الحالة الفعلية','أستخدم صورة قديمة','أؤكد الإنجاز رغم وجود الأوساخ','الصور لا تغني عن التنفيذ أو الفحص.']),
 Q('zones',['Ein Tuch aus dem WC soll für die Küchenfläche benutzt werden. Wie entscheidest du?','Nicht verwenden; das zu dieser Zone gehörende freigegebene Material nehmen','Mit Wasser abspülen und benutzen','Nur die andere Seite des Tuchs nehmen','Arbeitsmittel getrennt nach Bereich einsetzen, wie im betrieblichen Plan vorgesehen.'],
 ['Someone suggests using a toilet cloth on a kitchen surface. What do you do?','Do not use it; choose approved equipment for that zone','Rinse it and use it','Use the other side','Separate equipment by zone according to the branch plan.'],
 ['يقترح أحدهم استخدام قطعة قماش من الحمام على سطح المطبخ. ماذا تفعل؟','لا أستخدمها؛ أختار الأدوات المعتمدة لتلك المنطقة','أشطفها وأستخدمها','أستخدم الجانب الآخر','تفصل الأدوات حسب المنطقة وفق خطة الفرع.'])
 ],
 'reinigung:3':[
 Q('review',['Ein neues Gerät oder ein geänderter Arbeitsablauf wird eingeführt. Was muss die Leitung für HACCP veranlassen?','Gefahrenanalyse und Verfahren prüfen lassen, bei Bedarf aktualisieren und die Mitarbeitenden einweisen','Die alte Anleitung ungeprüft weiterverwenden','Nur die Gerätenummer ändern','Geänderte Prozesse müssen in der HACCP-Prüfung berücksichtigt werden.'],
 ['A new machine or changed process is introduced. What should management arrange?','Review hazard analysis and procedures, update if needed and instruct staff','Keep the old instructions without review','Only change the equipment number','Changed processes need HACCP review.'],
 ['تم إدخال جهاز جديد أو تغيير طريقة العمل. ماذا تنظم الإدارة؟','مراجعة تحليل المخاطر والإجراءات وتحديثها عند الحاجة وتدريب العاملين','استخدام التعليمات القديمة دون مراجعة','تغيير رقم الجهاز فقط','تغييرات العمليات تستلزم مراجعة هاسب.'])
 ],
 'lager:1':[
 Q('nova-log',['Fallbeispiel NOVA: Was gehört laut ForHuman-Temperaturbogen zur täglichen Kontrolle?','Kühlschränke 1–3, Tiefkühlgeräte 1–2 und Kühltisch mit Datum und Name erfassen','Nur einen beliebigen Kühlschrank notieren','Nur das Datum eintragen','Die NOVA-Liste enthält täglich drei Kühlschränke, zwei Tiefkühlgeräte und einen Kühltisch mit Datum und Name/Unterschrift. Andere Filialen haben eigene Listen.'],
 ['NOVA example: what must the ForHuman temperature sheet cover each day?','Record fridges 1–3, freezers 1–2 and cooled worktop with date and name','Record just any one fridge','Enter only the date','The NOVA sheet includes three fridges, two freezers and a cooled worktop daily, with date and name/signature. Other branches use their own lists.'],
 ['مثال نوفا: ماذا تشمل استمارة فورهيومن اليومية لدرجات الحرارة؟','تسجيل الثلاجات ١–٣ والمجمّدات ١–٢ وطاولة التبريد مع التاريخ والاسم','تسجيل ثلاجة واحدة فقط','تسجيل التاريخ فقط','استمارة نوفا تشمل يومياً ثلاث ثلاجات ومجمّدين وطاولة تبريد مع التاريخ والاسم والتوقيع. لكل فرع آخر قائمته الخاصة.']),
 Q('nova-deviation',['Fallbeispiel NOVA: Der Messwert weicht auffällig von der betrieblichen Vorgabe ab. Was verlangt der Temperaturbogen?','Abweichung sofort melden und den tatsächlichen Messwert festhalten','Bis morgen warten','Einen passenden Wert eintragen','Die NOVA-Liste fordert die tägliche Erfassung und sofortige Meldung auffälliger Abweichungen.'],
 ['NOVA example: the reading differs noticeably from the branch requirement. What does the sheet require?','Report immediately and record the actual reading','Wait until tomorrow','Enter a value that fits','The NOVA sheet calls for daily entries and prompt reporting of unusual deviations.'],
 ['مثال نوفا: القيمة تختلف بوضوح عن تعليمات الفرع. ماذا تطلب الاستمارة؟','أبلغ فوراً وأسجل القيمة الفعلية','أنتظر حتى الغد','أكتب قيمة مناسبة بدلاً منها','استمارة نوفا تطلب التسجيل اليومي والإبلاغ الفوري عن الانحرافات الملحوظة.'])
 ],
 'lager:2':[
 Q('goods',['Bei der Anlieferung fehlt ein geforderter Nachweis zur Kühlkette. Was tust du?','Ware bis zur Klärung nicht freigeben und die Abweichung dokumentieren','Einlagern und sofort verwenden','Den Nachweis selbst erfinden','Die Annahme folgt den freigegebenen Kriterien der Filiale.'],
 ['A required cold-chain record is missing at delivery. What do you do?','Do not release the stock until clarified and document the deviation','Store it and use it immediately','Invent the record','Acceptance follows approved branch criteria.'],
 ['ينقص إثبات مطلوب لسلسلة التبريد عند الاستلام. ماذا تفعل؟','لا أفرج عن البضاعة حتى التوضيح وأوثق الانحراف','أخزنها وأستخدمها فوراً','أخترع الإثبات','الاستلام يتبع المعايير المعتمدة للفرع.'])
 ],
 'kueche:1':[
 Q('raw-ready',['Rohes Hähnchen kam mit verzehrfertiger Ware in Kontakt. Was tust du?','Betroffene Ware nicht ausgeben, sofort melden und nach freigegebenem Plan handeln','Ware einfach wieder trennen und ausgeben','Nur die Verpackung wechseln','Mögliche Kreuzkontamination muss bewertet und beherrscht werden.'],
 ['Raw chicken contacted ready-to-eat food. What do you do?','Do not serve affected food; report and follow the approved plan','Separate and serve it','Just change packaging','Possible cross-contamination must be assessed and controlled.'],
 ['لامس الدجاج النيء طعاماً جاهزاً للأكل. ماذا تفعل؟','لا أقدّم الطعام المعني؛ أبلغ فوراً وأتبع الخطة المعتمدة','أفصل الطعام وأقدمه','أغيّر التغليف فقط','يجب تقييم التلوث المتبادل المحتمل والسيطرة عليه.'])
 ],
 'kueche:2':[
 Q('cooking',['Die vorgeschriebene Kontrolle des Garzustands kann nicht durchgeführt werden. Was machst du?','Betroffene Charge zurückhalten und Leitung informieren','Nach Farbe allein entscheiden','Weil es eilt, ausgeben','Die im freigegebenen Plan festgelegte Prüfung muss möglich sein.'],
 ['The required cooking check cannot be performed. What do you do?','Hold the affected batch and notify management','Decide by colour alone','Serve because it is busy','The check specified in the approved plan must be possible.'],
 ['لا يمكن إجراء فحص النضج المطلوب. ماذا تفعل؟','أحجز الدفعة المعنية وأبلغ الإدارة','أقرر حسب اللون فقط','أقدمها بسبب ضغط العمل','يجب التمكن من تنفيذ الفحص المحدد في الخطة المعتمدة.'])
 ],
 'schaedlinge:1':[
 Q('pest',['Du bemerkst Hinweise auf Schädlingsbefall neben offenen Lebensmitteln. Was machst du?','Gefährdete Ware nicht verwenden, Bereich melden, dokumentieren und zuständige Leitung einschalten','Die Spuren verdecken','Selbst beliebiges Schädlingsmittel neben dem Essen sprühen','Der Betrieb muss die betroffene Ware und den Befall nach Plan behandeln.'],
 ['You notice signs of pests near uncovered food. What do you do?','Do not use affected food, report and record the area and notify management','Cover the traces','Spray any pesticide next to the food','The business must handle affected food and infestation according to its plan.'],
 ['لاحظت آثار آفات قرب طعام مكشوف. ماذا تفعل؟','لا أستخدم الطعام المتأثر وأبلغ عن المنطقة وأوثقها وأخبر الإدارة','أخفي الآثار','أرش أي مبيد بجانب الطعام','تعالج المنشأة الغذاء المتأثر والآفات وفق خطتها.'])
 ],
 'gefahrstoffe:1':[
 Q('chemical',['Eine Reinigungsflasche ist nicht eindeutig gekennzeichnet. Was machst du?','Nicht benutzen, sichern und Leitung nach dem freigegebenen Produkt fragen','Am Geruch erkennen und einsetzen','Mit einem anderen Mittel mischen','Nur eindeutig identifizierte, geeignete und freigegebene Mittel verwenden.'],
 ['A cleaning bottle is not clearly labelled. What do you do?','Do not use it, secure it and ask management for the approved product','Guess from the smell and use it','Mix it with another product','Use only clearly identified, suitable and approved products.'],
 ['عبوة تنظيف غير محددة بوضوح. ماذا تفعل؟','لا أستخدمها وأؤمّنها وأسأل الإدارة عن المنتج المعتمد','أتعرف عليها بالرائحة وأستخدمها','أخلطها بمادة أخرى','تستخدم فقط المواد المحددة بوضوح والمناسبة والمعتمدة.'])
 ],
 'filialleitung:1':[
 Q('metro',['Ein Mitarbeiter hat den METRO-Kurslink geöffnet. Was zählt in ForHuman als bestätigter externer Schulungsnachweis?','Teilnahmebescheinigung hochladen und durch berechtigte Leitung prüfen lassen','Der Linkklick','Mündliche Behauptung ohne Beleg','Die METRO-Schulung ersetzt interne Pflichtprüfungen nicht.'],
 ['An employee opened the METRO course link. What counts as confirmed external training evidence in ForHuman?','Upload the certificate and have authorised management review it','The link click','A verbal claim without evidence','METRO training does not replace internal mandatory assessments.'],
 ['فتح موظف رابط دورة مترو. ما الإثبات المعتمد للتدريب الخارجي في فورهيومن؟','رفع شهادة المشاركة ومراجعتها من الإدارة المخولة','فتح الرابط فقط','ادعاء شفهي دون إثبات','تدريب مترو لا يغني عن الاختبارات الداخلية الإلزامية.'])
 ]
};
