# Use the same Xcodeproj library as CocoaPods. Keep the UI runner in a
# separate project so it cannot become an app target or signing dependency.
require 'xcodeproj'

project = Xcodeproj::Project.new('Capture.xcodeproj')
target = project.new_target(:ui_test_bundle, 'Capture', :ios, '16.4', nil, :swift)
target.add_file_references([project.main_group.new_file('Capture.swift')])
target.build_configurations.each do |config|
  config.build_settings.merge!(
    'PRODUCT_BUNDLE_IDENTIFIER' => 'org.example.mirra.ui',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'SWIFT_VERSION' => '5.0',
    'SUPPORTED_PLATFORMS' => 'iphonesimulator',
    'TARGETED_DEVICE_FAMILY' => '1'
  )
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target, false)
scheme.add_test_target(target)
scheme.save_as(project.path, 'Capture', true)
