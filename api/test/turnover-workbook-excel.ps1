[CmdletBinding()]
param(
    [string]$FixtureDirectory = $env:TURNOVER_WORKBOOK_FIXTURE_DIR,
    [switch]$RequireExcel
)

$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
    $null -eq [Type]::GetTypeFromProgID('Excel.Application')) {
    if ($RequireExcel) { throw 'Desktop Excel COM (Excel.Application) is unavailable.' }
    Write-Host 'SKIP: desktop Excel COM (Excel.Application) is unavailable.'
    return
}
if (-not $FixtureDirectory) { throw 'Set TURNOVER_WORKBOOK_FIXTURE_DIR or pass -FixtureDirectory.' }
$fixturePath = (Get-Item -LiteralPath $FixtureDirectory).FullName

$filterTitle = 'Итоги по видимым строкам'
$footerTitle = 'Итого по всей выгрузке — без учёта фильтра'
$filterTotal = 'Итого по фильтру'
$storeTotal = 'Итого по магазину'
$xlFilterValues = 7
$script:scenarios = 0

function Assert-Equal($Actual, $Expected, [string]$Context) {
    if ($Actual -cne $Expected) { throw "$Context`: expected <$Expected>, got <$Actual>" }
}

function Assert-Pattern($Actual, [string]$Pattern, [string]$Context) {
    if ([string]$Actual -cnotmatch $Pattern) { throw "$Context`: expected /$Pattern/, got <$Actual>" }
}

function Read-Layout($Sheet, [string[]]$ProductNames) {
    $auto = $Sheet.AutoFilter
    if ($null -eq $auto) { throw "No worksheet AutoFilter: $($Sheet.Name)" }
    $autoRange = $auto.Range
    Assert-Equal $autoRange.Row 1 'AutoFilter header row'
    Assert-Equal $autoRange.Column 1 'AutoFilter first column'
    $fields = @{}
    for ($col = 1; $col -le $autoRange.Columns.Count; $col++) {
        $label = [string]$Sheet.Cells.Item(1, $col).Value2
        if ($label) { $fields[$label] = $col }
    }
    $title = $null
    $footer = $null
    $used = $Sheet.UsedRange
    $last = $used.Row + $used.Rows.Count - 1
    for ($row = 2; $row -le $last; $row++) {
        switch ($Sheet.Cells.Item($row, 1).Value2) {
            $filterTitle { $title = $row }
            $footerTitle { $footer = $row }
        }
    }
    if (-not $title -or -not $footer -or $title -ge $footer) { throw "Missing distinct filter and whole-export sections: $($Sheet.Name)" }
    if (-not $fields.ContainsKey('Номенклатура')) { throw "Missing product header: $($Sheet.Name)" }
    $expectedNames = @($ProductNames | Sort-Object) -join '|'
    $products = @(Get-ProductRows $Sheet $fields['Номенклатура'] ($title - 1) $ProductNames)
    $actualNames = @($products | ForEach-Object { $Sheet.Cells.Item($_, $fields['Номенклатура']).Value2 } | Sort-Object) -join '|'
    Assert-Equal $actualNames $expectedNames "$($Sheet.Name) fixture products before either totals section"
    $bodyEnd = $products[-1]
    Assert-Equal ($autoRange.Row + $autoRange.Rows.Count - 1) $bodyEnd "$($Sheet.Name) effective AutoFilter ends on the last fixture product"
    $metrics = @{}
    for ($col = 1; $col -le $autoRange.Columns.Count; $col++) {
        $label = [string]$Sheet.Cells.Item($title + 1, $col).Value2
        if ($label) { $metrics[$label] = $col }
    }
    foreach ($label in @('Магазин', 'Категория / итог', 'Себестоимость продаж, ₸', 'ТБД', 'Продажи по единицам')) {
        if (-not $metrics.ContainsKey($label)) { throw "Summary header not found: $label" }
        Assert-Equal $Sheet.Columns.Item($metrics[$label]).EntireColumn.Hidden $false "Summary column visibility: $label"
    }
    $categories = @()
    for ($row = $title + 2; $row -lt $footer; $row++) {
        $category = $Sheet.Cells.Item($row, $metrics['Категория / итог']).Value2
        if (-not $category) { continue }
        if ($category -notin @($filterTotal, $storeTotal)) { $categories += $row }
    }
    return @{ Sheet = $Sheet; Range = $autoRange; Fields = $fields; Metrics = $metrics; FirstTotal = $title + 2;
        ProductNames = $ProductNames; BodyEnd = $bodyEnd; FilterWidth = $autoRange.Columns.Count;
        Categories = $categories; Footer = $footer; Last = $last }
}

function Get-ProductRows($Sheet, [int]$Column, [int]$LastRow, [string[]]$Names) {
    for ($row = 2; $row -le $LastRow; $row++) {
        if ($Sheet.Cells.Item($row, $Column).Value2 -cin $Names) { $row }
    }
}

function Assert-FilterRange($Layout) {
    $current = $Layout.Sheet.AutoFilter
    if ($null -eq $current) { throw "$($Layout.Sheet.Name) lost its AutoFilter." }
    $range = $current.Range
    Assert-Equal $range.Row 1 "$($Layout.Sheet.Name) effective AutoFilter top row"
    Assert-Equal $range.Column 1 "$($Layout.Sheet.Name) effective AutoFilter first column"
    Assert-Equal $range.Rows.Count $Layout.BodyEnd "$($Layout.Sheet.Name) effective AutoFilter bottom row"
    Assert-Equal $range.Columns.Count $Layout.FilterWidth "$($Layout.Sheet.Name) effective AutoFilter width"
}

function Read-Footer($Layout) {
    $values = @()
    for ($row = $Layout.Footer; $row -le $Layout.Last; $row++) {
        if ($Layout.Sheet.Rows.Item($row).EntireRow.Hidden) { throw 'AutoFilter or outline hid a whole-export footer row.' }
        for ($col = 1; $col -le $Layout.Range.Columns.Count; $col++) { $values += $Layout.Sheet.Cells.Item($row, $col).Value2 }
    }
    ConvertTo-Json -InputObject $values -Compress
}

function Set-Filter($Layout, [string]$Header, $Criteria) {
    [void]$Layout.Sheet.Activate()
    $field = $Layout.Fields[$Header]
    if (-not $field) { throw "AutoFilter field not found: $Header" }
    if ($Criteria -is [array]) { [void]$Layout.Range.AutoFilter($field, [object[]]$Criteria, $xlFilterValues) }
    else { [void]$Layout.Range.AutoFilter($field, $Criteria) }
}

function Clear-Filter($Layout) {
    [void]$Layout.Sheet.Activate()
    if ($Layout.Sheet.FilterMode) { [void]$Layout.Sheet.ShowAllData() }
}

function Sort-ByQuantityDescending($Layout, [string]$QuantityHeader) {
    [void]$Layout.Sheet.Activate()
    $auto = $Layout.Sheet.AutoFilter
    $sort = $auto.Sort
    $column = $auto.Range.Columns.Item($Layout.Fields[$QuantityHeader])
    [void]$sort.SortFields.Clear()
    [void]$sort.SortFields.Add($column, 0, 2) # xlSortOnValues, xlDescending
    $sort.Header = 1 # xlYes
    [void]$sort.Apply()
}

function Assert-ProductSales($Layout, [string]$QuantityHeader, [string]$Order) {
    $products = @(Get-ProductRows $Layout.Sheet $Layout.Fields['Номенклатура'] $Layout.BodyEnd $Layout.ProductNames)
    $items = foreach ($row in $products) {
        $store = $Layout.Sheet.Cells.Item($row, $Layout.Fields['Магазин']).Value2
        $name = $Layout.Sheet.Cells.Item($row, $Layout.Fields['Номенклатура']).Value2
        $expected = switch ("$store|$name") {
            'Астана|Кофе' { @{ Qty = 3.5; Cost = 12000 } }
            'Астана|Чай' { @{ Qty = 0; Cost = 0 } }
            'Павлодар|Чай' { @{ Qty = 2.75; Cost = 4000 } }
            default { throw "Unexpected product after sort: $store / $name" }
        }
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Fields[$QuantityHeader]).Value2 $expected.Qty "$($Layout.Sheet.Name) quantity for $store / $name"
        $costField = $Layout.Fields['Продажи за период по себестоимости, ₸']
        if ($costField) {
            Assert-Equal $Layout.Sheet.Cells.Item($row, $costField).Value2 $expected.Cost "$($Layout.Sheet.Name) sales cost for $store / $name"
        }
        "$store|$name"
    }
    Assert-Equal ($items -join ';') $Order "$($Layout.Sheet.Name) product order after independently sorting one worksheet"
}

function Find-SummaryRow($Layout, [string]$Store, [string]$Category) {
    for ($row = $Layout.FirstTotal; $row -lt $Layout.Footer; $row++) {
        $label = $Layout.Sheet.Cells.Item($row, $Layout.Metrics['Категория / итог']).Value2
        $storeLabel = $Layout.Sheet.Cells.Item($row, $Layout.Metrics['Магазин']).Value2
        if ([string]$label -ceq $Category -and [string]$storeLabel -ceq $Store) { return $row }
    }
}

function Assert-NoTotal($Layout, [string]$Store, [string]$Category) {
    if (Find-SummaryRow $Layout $Store $Category) { throw "Filtered-out total is still presented: $Store|$Category" }
}

function Assert-Total($Layout, [string]$Store, [string]$Category, $Money, [string]$Idle, [string[]]$UnitPatterns = @()) {
    $key = "$Store|$Category"
    $row = Find-SummaryRow $Layout $Store $Category
    if (-not $row) { throw "Missing summary row: $key" }
    $label = "$($Layout.Sheet.Name) $key"
    $scopeCell = $Layout.Sheet.Cells.Item($row, $Layout.Metrics['Категория / итог'])
    Assert-Equal ([bool]$scopeCell.DisplayFormat.Font.Bold) ($Category -in @($filterTotal, $storeTotal)) "$label visual hierarchy after filtering"
    if ($Category -in @($filterTotal, $storeTotal)) {
        Assert-Equal $Layout.Sheet.Rows.Item($row).EntireRow.Hidden $false "$label subtotal visibility"
    }
    $actualMoney = $Layout.Sheet.Cells.Item($row, $Layout.Metrics['Себестоимость продаж, ₸']).Value2
    if ($Money -is [string]) { Assert-Pattern $actualMoney $Money "$label cost" }
    else {
        if ($null -eq $actualMoney -or $actualMoney -is [string]) { throw "$label cost must be numeric ($Money), got <$actualMoney>" }
        Assert-Equal $actualMoney $Money "$label cost"
    }
    $actualIdle = $Layout.Sheet.Cells.Item($row, $Layout.Metrics['ТБД']).Value2
    Assert-Pattern $actualIdle $Idle "$label idle share and counts"
    if ($UnitPatterns.Count) {
        $units = [string]$Layout.Sheet.Cells.Item($row, $Layout.Metrics['Продажи по единицам']).Value2
        foreach ($pattern in $UnitPatterns) { Assert-Pattern $units $pattern "$label sales quantity by unit" }
    }
}

function Assert-ProductCount($Layout, [int]$Count) {
    $products = Get-ProductRows $Layout.Sheet $Layout.Fields['Номенклатура'] $Layout.BodyEnd $Layout.ProductNames
    $visible = @($products | Where-Object { -not $Layout.Sheet.Rows.Item($_).EntireRow.Hidden }).Count
    Assert-Equal $visible $Count "$($Layout.Sheet.Name) visible product rows"
}

function Complete-Scenario([string]$Context, [switch]$BothSheets) {
    Assert-FilterRange $main
    Assert-FilterRange $source
    Assert-Equal (Read-Footer $main) $mainFooter "$Context, calculation footer"
    Assert-Equal (Read-Footer $source) $sourceFooter "$Context, sales footer"
    $script:scenarios++
    $worksheets = if ($BothSheets) { "$($main.Sheet.Name.Trim()), $($source.Sheet.Name.Trim())" } else { $layout.Sheet.Name.Trim() }
    Write-Verbose "Scenario $($script:scenarios) passed [$fixture / $worksheets]: $Context"
}

function Test-StandardFilters([bool]$Grouped) {
    $kg = '3[,.]5[^\r\n]*кг|кг[^\r\n]*3[,.]5'
    $pieces = '2[,.]75[^\r\n]*шт|шт[^\r\n]*2[,.]75'
    $allIdle = '^1 из 3 \(33[,.]33\s*%\)$'
    $teaIdle = '^1 из 2 \(50(?:[,.]0+)?\s*%\)$'
    foreach ($layout in @($main, $source)) {
        Assert-ProductCount $layout 3
        foreach ($row in $layout.Categories) {
            Assert-Equal $layout.Sheet.Rows.Item($row).EntireRow.Hidden $Grouped 'initial category outline state'
        }
        Assert-Total $layout '' $filterTotal 16000 $allIdle @($kg, $pieces)
        Assert-Total $layout 'Астана' $storeTotal 12000 '^1 из 2' @($kg)
        Assert-Total $layout 'Павлодар' $storeTotal 4000 '^0 из 1' @($pieces)
        Assert-Total $layout 'Астана' 'Кофе' 12000 '^0 из 1' @($kg)
        Assert-Total $layout 'Астана' 'Чай' 0 '^1 из 1'
        Assert-Total $layout 'Павлодар' 'Чай' 4000 '^0 из 1' @($pieces)
        Complete-Scenario 'unfiltered report'

        Set-Filter $layout 'Магазин' 'Астана'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout '' $filterTotal 12000 $teaIdle @($kg)
        Assert-Total $layout 'Астана' $storeTotal 12000 $teaIdle
        Assert-NoTotal $layout 'Павлодар' $storeTotal
        Complete-Scenario 'one store, all categories'

        Set-Filter $layout 'Группа' 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal 12000 '^0 из 1' @($kg)
        Assert-Total $layout 'Астана' 'Кофе' 12000 '^0 из 1' @($kg)
        Assert-NoTotal $layout 'Астана' 'Чай'
        Complete-Scenario 'one store, one category'

        Set-Filter $layout 'Группа' @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout '' $filterTotal 12000 $teaIdle
        Complete-Scenario 'one store, two categories'

        Clear-Filter $layout
        Set-Filter $layout 'Магазин' @('Астана', 'Павлодар')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 3
        Assert-Total $layout '' $filterTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'two stores, all categories'

        Set-Filter $layout 'Номенклатура' 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout '' $filterTotal 4000 $teaIdle @($pieces)
        Assert-Total $layout 'Астана' $storeTotal 0 '^1 из 1'
        Assert-Total $layout 'Павлодар' $storeTotal 4000 '^0 из 1'
        Assert-Total $layout 'Павлодар' 'Чай' 4000 '^0 из 1' @($pieces)
        Complete-Scenario 'two stores, shared tea SKU'
        if ($Grouped) {
            $aStore = Find-SummaryRow $layout 'Астана' $storeTotal
            $aTea = Find-SummaryRow $layout 'Астана' 'Чай'
            $bTea = Find-SummaryRow $layout 'Павлодар' 'Чай'
            foreach ($expand in @($true, $false)) {
                $layout.Sheet.Rows.Item($aStore).EntireRow.ShowDetail = $expand
                [void]$excel.CalculateFull()
                Assert-Equal $layout.Sheet.Rows.Item($aTea).EntireRow.Hidden (-not $expand) 'selected store categories follow its outline'
                Assert-Equal $layout.Sheet.Rows.Item($bTea).EntireRow.Hidden $true 'the other store outline remains collapsed'
                Assert-ProductCount $layout 2
                Assert-Total $layout '' $filterTotal 4000 $teaIdle @($pieces)
                Complete-Scenario "selected store outline toggle with shared tea filter (expanded=$expand)"
            }
        }

        Clear-Filter $layout
        $quantityHeader = if ($layout.Fields.ContainsKey('Кол-во')) { 'Кол-во' } else { 'Продажи за период' }
        Set-Filter $layout $quantityHeader '>3'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal 12000 '^0 из 1' @($kg)
        Complete-Scenario 'quantity field, numeric filter'

        Clear-Filter $layout
        Set-Filter $layout 'Номенклатура' '='
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 0
        Assert-Total $layout '' $filterTotal '^$' '^Нет позиций$' @('^$')
        Assert-NoTotal $layout 'Астана' $storeTotal
        Complete-Scenario 'blank item filter matches no product rows'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 3
        Assert-Total $layout '' $filterTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'clear all filter fields'

        if ($Grouped) {
            foreach ($level in @(2, 1, 2)) {
                [void]$layout.Sheet.Activate()
                [void]$layout.Sheet.Outline.ShowLevels($level)
                [void]$excel.CalculateFull()
                foreach ($row in $layout.Categories) {
                    Assert-Equal $layout.Sheet.Rows.Item($row).EntireRow.Hidden ($level -eq 1) 'changing the native category outline'
                }
                Assert-ProductCount $layout 3
                Assert-Total $layout '' $filterTotal 16000 $allIdle @($kg, $pieces)
                Assert-Total $layout 'Астана' $storeTotal 12000 '^1 из 2'
                Complete-Scenario "category outline level $level"
            }
        }
    }
    Set-Filter $main 'Номенклатура' 'Чай'
    Set-Filter $source 'Магазин' 'Астана'
    [void]$excel.CalculateFull()
    Assert-Total $main '' $filterTotal 4000 $teaIdle @($pieces)
    Assert-Total $source '' $filterTotal 12000 $teaIdle @($kg)
    Complete-Scenario 'different simultaneous filters on separate worksheets' -BothSheets

    Clear-Filter $main
    Clear-Filter $source
    $layout = if ($Grouped) { $main } else { $source }
    $quantityHeader = if ($Grouped) { 'Продажи за период' } else { 'Кол-во' }
    Sort-ByQuantityDescending $layout $quantityHeader
    [void]$excel.CalculateFull()
    $original = 'Астана|Кофе;Астана|Чай;Павлодар|Чай'
    $sorted = 'Астана|Кофе;Павлодар|Чай;Астана|Чай'
    $mainOrder = if ($Grouped) { $sorted } else { $original }
    $salesOrder = if ($Grouped) { $original } else { $sorted }
    Assert-ProductSales $main 'Продажи за период' $mainOrder
    Assert-ProductSales $source 'Кол-во' $salesOrder
    Assert-Total $layout '' $filterTotal 16000 $allIdle @($kg, $pieces)
    Complete-Scenario 'native descending quantity sort preserves links on both sheets'

    Set-Filter $layout 'Номенклатура' 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Total $layout '' $filterTotal 4000 $teaIdle @($pieces)
    Assert-Total $layout 'Астана' $storeTotal 0 '^1 из 1'
    Assert-Total $layout 'Павлодар' $storeTotal 4000 '^0 из 1'
    Assert-ProductSales $main 'Продажи за период' $mainOrder
    Assert-ProductSales $source 'Кол-во' $salesOrder
    Complete-Scenario 'shared tea filter after native sort preserves both SKU-store positions'
}

function Test-EdgeFilters {
    $uncertified = '^ТБД не рассчитан$'
    foreach ($layout in @($main, $source)) {
        Assert-ProductCount $layout 5
        Assert-Total $layout '' $filterTotal '^Частично:.*15\s?987[,.]5.*оценка' $uncertified @('1[,.]75[^\r\n]*шт|шт[^\r\n]*1[,.]75')
        Complete-Scenario 'mixed known and unknown amounts with signed returns'

        Set-Filter $layout 'Номенклатура' 'Возврат'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal '-12[,.]5.*оценка' $uncertified @('-1[,.]25[^\r\n]*шт|шт[^\r\n]*-1[,.]25')
        Complete-Scenario 'estimated negative return only'

        Set-Filter $layout 'Номенклатура' 'Без стоимости'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal '^Не рассчитано$' $uncertified @('0[,.]25[^\r\n]*шт|шт[^\r\n]*0[,.]25')
        Complete-Scenario 'unknown money with a known fractional quantity'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
    }
}

function Test-ExactFilters {
    $full = '^Частично:\s*9007199254740992[,.]99$'
    foreach ($layout in @($main, $source)) {
        Assert-Total $layout '' $filterTotal $full '^1 из 3'
        Complete-Scenario 'unsafe fractional and signed costs plus unknown cost'

        Set-Filter $layout 'Номенклатура' 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal -0.02 '^1 из 1'
        Complete-Scenario 'exact subset containing only a signed numeric cost'

        Set-Filter $layout 'Номенклатура' 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout '' $filterTotal '^9007199254740993[,.]01$' '^0 из 1'
        Complete-Scenario 'exact subset containing only an unsafe fractional cost'

        Set-Filter $layout 'Номенклатура' @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout '' $filterTotal '^9007199254740992[,.]99$' '^1 из 2'
        Complete-Scenario 'exact unsafe subtotal with a signed return and no unknown cost'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-Total $layout '' $filterTotal $full '^1 из 3'
        Complete-Scenario 'reset restores the partial exact total'
    }
}

$excel = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    $fixtures = @('flat', 'grouped', 'uncertified', 'sample', 'exact')
    foreach ($fixture in $fixtures) {
        $file = Join-Path $fixturePath "turnover-filtered-$fixture.xlsx"
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing emitted fixture: $file" }
        $book = $excel.Workbooks.Open($file, 0, $true)
        try {
            Assert-Equal $book.Worksheets.Count 2 "$fixture worksheet count"
            $names = switch ($fixture) {
                'exact' { 'Кофе', 'Чай', 'Без стоимости' }
                { $_ -in @('sample', 'uncertified') } { 'Кофе', 'Чай', 'Чай', 'Возврат', 'Без стоимости' }
                default { 'Кофе', 'Чай', 'Чай' }
            }
            $main = Read-Layout $book.Worksheets.Item(1) $names
            $source = Read-Layout $book.Worksheets.Item(2) $names
            [void]$excel.CalculateFull()
            $mainFooter = Read-Footer $main
            $sourceFooter = Read-Footer $source
            Assert-Pattern $sourceFooter '"ИТОГО"[^\]]*17001' "$fixture authoritative sales footer"
            if ($fixture -in @('flat', 'grouped')) { Test-StandardFilters ($fixture -eq 'grouped') }
            elseif ($fixture -eq 'exact') { Test-ExactFilters }
            else { Test-EdgeFilters }
            Write-Host "PASS: $fixture (2 worksheets)"
        } finally {
            $book.Close($false)
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book)
        }
    }
} finally {
    if ($null -ne $excel) {
        $excel.Quit()
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel)
    }
}
Write-Host "PASS: $script:scenarios native Excel scenarios across $($fixtures.Count) workbooks ($($fixtures.Count * 2) worksheets)."
